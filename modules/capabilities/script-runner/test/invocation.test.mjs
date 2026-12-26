import {isDeepStrictEqual as sameScriptData} from 'node:util';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
import {test} from 'node:test';
import assert from 'node:assert/strict';
import nativePaths,{resolve} from 'node:path';
const paths={...nativePaths,windowsIsAbsolute:nativePaths.win32.isAbsolute};
const {parseScriptFragments,standardExecutorSyntax}=require('@laoban/script-config');

const {valueOrThrow,value,errors}=require('@laoban/errors');

const {dependencyClosure}=require('@laoban/graph');

const {expandScriptComposition,normaliseExecutionPlan,runExecutionPlan,edge,withArguments,wireModuleLinks,resolveInvocationIntent}=require('../src/index');

const root=resolve('fixture');
const fragment=(script,options={})=>({description:'test',script,...options});
const member=(name,scripts,variables={})=>({name,projectDirectory:root,directory:resolve(root,name),variables:{moduleName:name,...variables},programVariables:{},contributionNames:['common'],scripts:valueOrThrow(parseScriptFragments('fixture',scripts)),syntax:standardExecutorSyntax});
const expand=(scripts,names=['a','b'])=>expandScriptComposition('main',names.map(n=>member(n,scripts)),{paths,sameScriptData,platform:'linux'});
const plan=(scripts,names)=>normaliseExecutionPlan(paths,valueOrThrow(expand(scripts,names)),false);
const dependencies=(p,n)=>[...p.graph.outgoing.get(n.id).keys()].map(k=>p.graph.nodes.get(k));
test('repeated script calls have different occurrence identities and preserve per-module dependencies',()=>{
    const p=valueOrThrow(plan({main:fragment(['script:child','script:child']),child:fragment('echo ${moduleName}')}));
    assert.equal(p.graph.nodes.size,4);assert.equal(p.generations.length,2);
    for(const n of p.graph.nodes.values()){
        assert.equal(n.action.command,'echo '+n.target.module);
        if(n.path[0].step===2)assert.deepEqual(dependencies(p,n).map(d=>d.target.module),[n.target.module]);
    }
});
test('workspace command fans in all modules, then fans out to each module',()=>{
    const p=valueOrThrow(plan({main:fragment(['first','global:middle','last'])}));
    const nodes=[...p.graph.nodes.values()],middle=nodes.find(n=>n.target.scope==='workspace');
    assert.equal(nodes.length,5);assert.equal(middle.action.directory,root.replaceAll('\\','/'));
    assert.equal(dependencies(p,middle).length,2);
    for(const last of nodes.filter(n=>n.step===3))assert.ok(dependencies(p,last).includes(middle));
});
test('OS mismatch and false guard bypass invalid templates, missing or recursive references',()=>{
    const p=valueOrThrow(plan({main:fragment(['first',{command:'${missing}',osGuard:'windows'},
        {command:'script:main',guard:false},{command:'script:missing',guard:false},'last'])}));
    assert.equal(p.skipped.length,6);assert.equal(p.graph.nodes.size,4);
    for(const n of p.graph.nodes.values())if(n.step===5)assert.equal(dependencies(p,n).length,1);
});
test('active recursion, unresolved templates, missing reference and active reference policy are errors',()=>{
    for(const script of ['script:main','script:missing','echo ${missing}',{command:'script:child',status:true}]){
        const result=expand({main:fragment(script),child:fragment('echo ok')});
        assert.ok(result.errors,JSON.stringify(script));
    }
});
test('argument dictionary overrides and removes stale indexed values',()=>{
    assert.deepEqual(withArguments(['a'],{args:['old'],args0:'old',args2:'old',other:1}),{args:['a'],args0:'a',other:1});
});
test('workspace instances split by incompatible contribution selections',()=>{
    const scripts={main:fragment('global:hello')};
    const a=member('a',scripts),b={...member('b',scripts),contributionNames:['other']};
    const expansion=valueOrThrow(expandScriptComposition('main',[a,b],{paths,sameScriptData,platform:'linux'}));
    assert.equal(expansion.candidates.length,2);
});
test('singleton barriers enforce exclusivity and reject multiple runnable module instances',()=>{
    const p=valueOrThrow(plan({main:fragment([{command:'first',dependsOn:[]},{command:'global:middle',singleton:true,dependsOn:[]},{command:'last',dependsOn:[]}])}));
    assert.deepEqual(p.generations.map(g=>g.length),[2,1,2]);
    assert.match(plan({main:fragment({command:'hello',singleton:true})}).errors.join(' '),/singleton/);
});
test('a contradictory forward dependency across singleton is rejected',()=>{
    const result=plan({main:fragment([{command:'first',dependsOn:['later']},{command:'global:fence',singleton:true,dependsOn:[]},{name:'later',command:'last',dependsOn:[]}])});
    assert.ok(result.errors);
});
test('skip contraction preserves reachability for every five-vertex DAG and skip mask',()=>{
    const base=valueOrThrow(expand({main:fragment(['a','b','c','d','e'])},['a'])).candidates;
    const pairs=base.flatMap((a,i)=>base.slice(0,i).map(b=>[a.id,b.id]));
    for(let mask=0;mask<1<<pairs.length;mask++)for(let skip=0;skip<32;skip++){
        const candidates=base.map((n,i)=>skip&(1<<i)?{...n,action:{kind:'skipped',reason:'rejected',reference:false}}:n);
        const edges=pairs.flatMap(([a,b],i)=>mask&(1<<i)?[edge(a,b,'script')]:[]);
        const p=valueOrThrow(normaliseExecutionPlan(paths,{candidates,edges},false));
        for(const n of p.graph.nodes.values()){
            const closure=new Set([n.id]);for(let i=0;i<5;i++)for(const [a,b] of edges)if(closure.has(a))closure.add(b);
            assert.deepEqual([...dependencyClosure(p.graph,[n.id])].sort(),[...closure].filter(id=>p.graph.nodes.has(id)).sort());
        }
    }
});
test('failure blocks descendants, not independent module; soft failure releases dependants',async()=>{
    for(const stopOnError of [true,false]){
        const p=valueOrThrow(plan({main:fragment([{command:'first',stopOnError},'last'])}));
        const visited=[];
        const result=valueOrThrow(await runExecutionPlan(p,async n=>{
            visited.push(n);return n.step===1&&n.target.module==='a'?{value:{kind:'exited',code:7},warnings:['warning']}:value({kind:'completed'});
        }));
        assert.equal(result.succeeded,false);assert.equal(result.results.filter(r=>r.kind==='blocked').length,stopOnError?1:0);
        assert.equal(visited.length,stopOnError?3:4);
    }
});
test('infrastructure failure is a failed result; warnings survive',async()=>{
    const p=valueOrThrow(plan({main:fragment('hello')},['a']));
    const result=await runExecutionPlan(p,async()=>({...errors('cannot launch'),warnings:['warning']}));
    assert.deepEqual(result.warnings,['warning']);assert.equal(result.value.succeeded,false);
});
test('module dependency wiring crosses transparent intermediates, retains edge labels',()=>{
    const scripts={main:fragment('echo ${moduleName}',{linksOrder:true})};
    const expansion=valueOrThrow(expand(scripts,['a','c']));
    const graph={outgoing:new Map([['a',new Map([['b',new Set(['links'])]])],['b',new Map([['c',new Set(['devLinks'])]])],['c',new Map()]])};
    const wired=wireModuleLinks(graph,expansion),p=valueOrThrow(normaliseExecutionPlan(paths,wired,false));
    const a=[...p.graph.nodes.values()].find(n=>n.target.module==='a');
    const c=[...p.graph.nodes.values()].find(n=>n.target.module==='c');
    assert.deepEqual([...p.graph.outgoing.get(a.id).get(c.id)].sort(),['links:devLinks','links:links']);
});

test('invocation mode truth table, clean default, and conflicting flags',()=>{
    for(const clean of [false,true]){
        assert.deepEqual(valueOrThrow(resolveInvocationIntent({clean})),{mode:clean?'build':'make',clean});
        assert.deepEqual(valueOrThrow(resolveInvocationIntent({make:true,clean})),{mode:'make',clean});
        assert.deepEqual(valueOrThrow(resolveInvocationIntent({build:true,clean})),{mode:'build',clean});
        assert.deepEqual(valueOrThrow(resolveInvocationIntent({failing:true,clean})),{mode:'failing',clean});
        for(const flags of [{make:true,build:true},{make:true,failing:true},{build:true,failing:true},{make:true,build:true,failing:true}])
            assert.match(resolveInvocationIntent({...flags,clean}).errors.join(' '),/--make.*--build.*--failing/);
    }
    assert.deepEqual(valueOrThrow(resolveInvocationIntent({})),{mode:'make',clean:false});
});
test('authoritative typed options propagate to references, guards, and both concrete scopes without changing group identity',()=>{
    const scripts={
        main:fragment(['script:${options.mode}',{command:'global:echo clean',guard:'${options.clean}'}]),
        make:fragment(['echo ${options.mode} ${options.clean}','global:echo ${options.mode} ${options.clean}']),
        build:fragment(['echo ${options.mode} ${options.clean}','global:echo ${options.mode} ${options.clean}']),
        failing:fragment(['echo ${options.mode} ${options.clean}','global:echo ${options.mode} ${options.clean}'])
    };
    const members=['a','b'].map(name=>({...member(name,scripts,{options:{mode:'wrong',clean:true}}),programVariables:{options:{mode:name}}}));
    for(const mode of ['make','build','failing']){
        const expanded=valueOrThrow(expandScriptComposition('main',members,{paths,sameScriptData,platform:'linux',intent:{mode,clean:false}}));
        const p=valueOrThrow(normaliseExecutionPlan(paths,expanded));
        const nodes=[...p.graph.nodes.values()];
        assert.equal(nodes.length,3);assert.equal(p.skipped.length,1);
        assert.equal(nodes.filter(n=>n.target.scope==='workspace').length,1);
        assert.ok(nodes.every(n=>n.action.command==='echo '+mode+' false'));
    }
    const defaultPlan=valueOrThrow(normaliseExecutionPlan(paths,valueOrThrow(expandScriptComposition('main',members,{paths,sameScriptData,platform:'linux'}))));
    assert.ok([...defaultPlan.graph.nodes.values()].every(n=>n.action.command==='echo make false'));
});
test('build bypasses impact selection, make requires explicit impact knowledge',()=>{
    const m=member('a',{main:fragment({command:'echo ok',make:true})});
    assert.match(expandScriptComposition('main',[m],{paths,sameScriptData,platform:'linux'}).errors.join(' '),/make requires impact knowledge/);
    const p=valueOrThrow(expandScriptComposition('main',[m],{paths,sameScriptData,platform:'linux',intent:{mode:'build',clean:false}}));
    assert.equal(p.candidates[0].action.command,'echo ok');
    const skipped=valueOrThrow(expandScriptComposition('main',[m],{paths,sameScriptData,platform:'linux',impactedModules:new Set()}));
    assert.equal(skipped.candidates[0].action.reason,'unaffected');
    const retry={paths,sameScriptData,platform:'linux',intent:{mode:'failing',clean:false},impactedModules:new Set()};
    assert.equal(valueOrThrow(expandScriptComposition('main',[m],retry)).candidates[0].action.reason,'unaffected');
    assert.equal(valueOrThrow(expandScriptComposition('main',[m],{...retry,impactedModules:new Set(['a'])})).candidates[0].action.kind,'ready');
    const active=valueOrThrow(expandScriptComposition('main',[m],{paths,sameScriptData,platform:'linux',impactedModules:new Set(['a'])}));
    assert.equal(active.candidates[0].action.command,'echo ok');
    const workspace=member('a',{main:fragment({command:'global:echo ok',make:true})});
    assert.match(expandScriptComposition('main',[workspace],{paths,sameScriptData,platform:'linux',intent:{mode:'build',clean:false}}).errors.join(' '),/make requires module scope/);
});

test('impact skips only opted-in module steps before template rendering and contracts the graph',()=>{
    const scripts={main:fragment(['first',{command:'echo ${needed}',make:true},'last'])};
    const ms=[member('a',scripts,{needed:'a'}),member('b',scripts)];
    const options={paths,sameScriptData,platform:'linux',impactedModules:new Set(['a'])};
    const p=valueOrThrow(normaliseExecutionPlan(paths,valueOrThrow(expandScriptComposition('main',ms,options)),false));
    assert.equal(p.graph.nodes.size,5);
    assert.equal(p.skipped[0].action.reason,'unaffected');
    const b=[...p.graph.nodes.values()].filter(n=>n.target.module==='b');
    assert.deepEqual(dependencies(p,b.find(n=>n.step===3)).map(n=>n.step),[1]);
    assert.ok(expandScriptComposition('main',ms,{...options,intent:{mode:'build',clean:false}}).errors);
});
test('global validation knowledge is group-local, mode-aware and safe for native pnpm filters',()=>{
    const scripts={main:fragment({command:'global:validate ${validationModuleNames|join(",")}',guard:'${hasValidationModules}'})};
    const ms=[member('a',scripts),member('b',scripts),member('c',scripts)];
    const options={paths,sameScriptData,platform:'linux',impactedModules:new Set(['b'])};
    assert.equal(valueOrThrow(expandScriptComposition('main',ms,options)).candidates[0].action.command,'validate b');
    assert.equal(valueOrThrow(expandScriptComposition('main',ms,{...options,intent:{mode:'build',clean:false}})).candidates[0].action.command,'validate a,b,c');
    assert.equal(valueOrThrow(expandScriptComposition('main',ms,{...options,impactedModules:new Set()})).candidates[0].action.kind,'skipped');

});

test('changed and impacted variables are authoritative, group-local and distinct from build selection',()=>{
    const command='global:echo ${changedModuleNames|join(",")}:${impactedModuleNames|join(",")}:${impactedModuleDirectories|join(",")}:${validationModuleDirectories|join(",")}';
    const scripts={main:fragment(command)};
    const ms=['a','b','c'].map(name=>({...member(name,scripts),programVariables:{changedModuleNames:[name],impactedModuleDirectories:['bogus']}}));
    const options={paths,sameScriptData,platform:'linux',changedModules:new Set(['b']),impactedModules:new Set(['b','c'])};
    const commands=(members,overrides={})=>valueOrThrow(expandScriptComposition('main',members,{...options,...overrides})).candidates.map(c=>c.action.command);
    assert.deepEqual(commands(ms),['echo b:b,c:b,c:b,c']);
    assert.deepEqual(commands([ms[2]]),['echo :c:c:c']);
    assert.deepEqual(commands(ms,{intent:{mode:'build',clean:false}}),['echo b:b,c:b,c:a,b,c']);
    const unknown={main:fragment('global:echo ${changedModuleNames ? "known" : "unknown"}')};
    assert.equal(valueOrThrow(expandScriptComposition('main',[member('a',unknown)],{...options,changedModules:null})).candidates[0].action.command,'echo unknown');
});

test('unfiltered native validation requires the whole project in one concrete group',()=>{
    const command='global:validate ${allValidationModules ? "all" : validationModuleNames|join(",")}';
    const scripts={main:fragment({command,guard:'${hasValidationModules}'})};
    const ms=['a','b','c'].map(name=>member(name,scripts));
    const inventory=new Map([[root,new Set(['a','b','c'])]]);
    const options={paths,sameScriptData,platform:'win32',projectModuleNames:inventory};
    const build={mode:'build',clean:false};
    const commands=(members,overrides={})=>valueOrThrow(expandScriptComposition('main',members,{...options,...overrides})).candidates.filter(c=>c.action.kind==='ready').map(c=>c.action.command);
    assert.deepEqual(commands(ms,{impactedModules:new Set(['a','b','c'])}),['validate all']);
    assert.deepEqual(commands(ms,{intent:build}),['validate all']);
    const filtered=(...names)=>'validate '+names.join(',');
    assert.deepEqual(commands(ms,{impactedModules:new Set(['b'])}),[filtered('b')]);
    assert.deepEqual(commands([ms[1]],{intent:build}),[filtered('b')]);
    assert.deepEqual(commands(ms,{impactedModules:new Set()}),[]);
    assert.deepEqual(commands(ms,{projectModuleNames:undefined}),[filtered('a','b','c')]);
    const incompatible={...ms[2],contributionNames:['different']};
    assert.deepEqual(commands([ms[0],ms[1],incompatible],{intent:build}),[filtered('a','b'),filtered('c')]);
});

test('report templates are evaluated per selected module, not the workspace command context',()=>{
    const result={scope:'modules',file:'${report}',clean:{file:'${report}'},archive:'.laoban/results/${workspaceModuleOffset}/${report}',
        extractor:'grep',extract:{status:{pattern:'^${moduleName}:',operation:'none'}}};
    const scripts={main:fragment({command:'global:pnpm -r run build',result})};
    const project=resolve(root,'child');
    const members=['a','b','c'].map(name=>({...member(name,scripts,{report:name+'.txt'}),projectDirectory:project,directory:resolve(project,name)}));
    const opts={paths,sameScriptData,platform:'linux',workspaceRoot:root,impactedModules:new Set(['a','b'])};
    const expansion=valueOrThrow(expandScriptComposition('main',members,opts));
    assert.equal(expansion.candidates.length,1);
    const action=expansion.candidates[0].action;
    assert.deepEqual(action.reports.map(r=>[r.module,r.definition.file,r.definition.archive,r.definition.extract.status.pattern]),[
        ['a','a.txt','.laoban/results/child/a/a.txt','^a:'],['b','b.txt','.laoban/results/child/b/b.txt','^b:']]);
    assert.equal(valueOrThrow(expandScriptComposition('main',members,{...opts,intent:{mode:'build',clean:false}})).candidates[0].action.reports.length,3);
});
test('invalid report paths, mismatched cleanup, regex and archive collisions fail planning before dispatch',()=>{
    const report={scope:'modules',file:'${file}',clean:{file:'${clean}'},archive:'.laoban/results/${moduleName}/report.txt',extractor:'grep',
        extract:{status:{pattern:'${pattern}',operation:'none'}}};
    const plan=(result,variables,guard=true)=>expandScriptComposition('main',['a','b'].map(name=>member(name,{main:fragment({command:'global:pnpm',guard,result})},variables)),{paths,sameScriptData,platform:'linux'});
    const vars={file:'report.txt',clean:'report.txt',pattern:'error'};
    for(const overrides of [{file:'../report.txt'},{file:'C:/report.txt'},{file:'CON.txt'},{clean:'other.txt'},{pattern:'['},{file:null}])
        assert.ok('errors' in plan(report,{...vars,...overrides}),JSON.stringify(overrides));
    for(const archive of ['.laoban/results/same.txt','${file}','.laoban/results/${missing}/report.txt'])
        assert.ok('errors' in plan({...report,archive},vars),archive);
    assert.equal(valueOrThrow(plan(report,{...vars,file:null},false)).candidates[0].action.kind,'skipped');
});
test('single-module and workspace report scopes use their own dictionaries and working directories',()=>{
    const base={file:'report.txt',extractor:'grep',extract:{status:{pattern:'error',operation:'none'}}};
    const scripts={main:fragment([
        {command:'shell:produce',directory:'output',result:{...base,scope:'module',archive:'.laoban/results/${workspaceModuleOffset}/report.txt'}},
        {command:'global:produce',directory:'out',result:{...base,scope:'workspace',archive:'.laoban/results/${workspaceProjectOffset}/workspace.txt'}}
    ])};
    const result=valueOrThrow(expand(scripts));
    assert.equal(result.candidates.length,3);
    for(const c of result.candidates){
        const [r]=c.action.reports;
        assert.equal(r.directory,c.action.directory);
        if(c.target.module===null){assert.equal(r.module,null);assert.equal(r.definition.archive,'.laoban/results/workspace.txt');}
        else{assert.equal(r.module,c.target.module);assert.equal(r.definition.archive,'.laoban/results/'+c.target.module+'/report.txt');}
    }
});

test('JSON report queries resolve independently for each validation module and reject invalid rendered syntax',()=>{
    const report={scope:'modules',file:'report.json',extractor:'jq',extract:'${query}'};
    const scripts={main:fragment({command:'global:pnpm test',result:report})};
    const plan=queries=>expandScriptComposition('main',queries.map((query,i)=>member(String(i),scripts,{query})),{paths,sameScriptData,platform:'linux'});
    const queries=['{status: .success}','{status: .passed}'];
    assert.deepEqual(valueOrThrow(plan(queries)).candidates[0].action.reports.map(r=>r.definition.extract),queries);
    assert.ok('errors' in plan(['{']));
});

test('identical explicit workspace singletons coalesce across inherited groups and preserve both frontiers',async()=>{
    const scripts={main:fragment(['before',{command:'global:once',singleton:true},'after'])};
    const a=member('a',scripts),b={...member('b',scripts),contributionNames:['other']};
    const expanded=valueOrThrow(expandScriptComposition('main',[a,b],{paths,sameScriptData,platform:'linux'}));
    const p=valueOrThrow(normaliseExecutionPlan(paths,expanded,false));
    const nodes=[...p.graph.nodes.values()],middle=nodes.find(n=>n.action.command==='once');
    assert.equal(nodes.length,5);assert.deepEqual(middle.members,['a','b']);
    assert.equal(dependencies(p,middle).length,2);
    for(const after of nodes.filter(n=>n.action.command==='after'))assert.ok(dependencies(p,after).includes(middle));
    const calls=[];
    const result=valueOrThrow(await runExecutionPlan(p,async n=>{calls.push(n.action.command);return n.action.command==='once'?errors('blocked'):value({kind:'completed'});},4));
    assert.equal(result.succeeded,false);assert.equal(calls.filter(c=>c==='once').length,1);assert.ok(!calls.includes('after'));
    const different={...b,scripts:member('b',{main:fragment(['before',{command:'global:different',singleton:true},'after'])}).scripts};
    assert.equal(valueOrThrow(expandScriptComposition('main',[a,different],{paths,sameScriptData,platform:'linux'})).candidates.filter(n=>n.singleton).length,2);
});

test('CLI intent validates ordering override values',()=>{
    for(const [flag,linksOrder] of [['forward',true],['reverse','reverse'],['none',false]])
        assert.deepEqual(valueOrThrow(resolveInvocationIntent({linksOrder:flag})),{mode:'make',clean:false,linksOrder});
    assert.match(resolveInvocationIntent({linksOrder:'backwards'}).errors.join(' '),/--links-order/);
});

test('workspace grouping actually uses the supplied comparison operation',()=>{
    const scripts={main:fragment('global:echo grouped')},members=['a','b'].map(name=>member(name,scripts));
    const seen=[];
    const equal=(a,b)=>{seen.push([a,b]);return sameScriptData(a,b);};
    const expand=sameScriptData=>valueOrThrow(expandScriptComposition('main',members,{paths,platform:'linux',sameScriptData}));
    assert.equal(expand(equal).candidates.length,1);
    assert.ok(seen.length>=3);
    assert.equal(expand(()=>false).candidates.length,2);
});

// Execution plans expose canonical slash-separated paths even when the injected
// filesystem uses Windows separators. Exercise both contracts on every host.
const canonical=path=>path.replaceAll('\\','/');
const initialisationFixtures=[
    {fixturePaths:paths,projectRoot:root,platform:process.platform},
    {fixturePaths:{...nativePaths.win32,windowsIsAbsolute:nativePaths.win32.isAbsolute},projectRoot:'C:\\fixture',platform:'win32'}
];

test('environment initialisation is inherited through composition and occurs once per project per invocation',async()=>{
    for(const {fixturePaths,projectRoot,platform} of initialisationFixtures){
        const resolveProject=fixturePaths.resolve;
        const projectMember=(name,scripts)=>({...member(name,scripts),projectDirectory:projectRoot,directory:resolveProject(projectRoot,name)});
        const scripts={
            main:fragment(['script:compile','script:test','script:compile']),
            compile:fragment('global:compile',{requiresInit:true}),
            test:fragment('global:test',{requiresInit:true}),
            initEnvironment:fragment('global:install')
        };
        const a=projectMember('a',scripts),b={...projectMember('b',scripts),contributionNames:['common','other']};
        const other=resolveProject(projectRoot,'other'),c={...projectMember('c',scripts),projectDirectory:other,directory:resolveProject(other,'c')};
        const noInit={...projectMember('d',{main:fragment('global:standalone')}),projectDirectory:resolveProject(projectRoot,'standalone')};
        const expanded=()=>valueOrThrow(expandScriptComposition('main',[a,b,c,noInit],{paths:fixturePaths,sameScriptData,platform}));
        for(let invocation=0;invocation<2;invocation++){
            const p=valueOrThrow(normaliseExecutionPlan(fixturePaths,expanded()));
            const nodes=[...p.graph.nodes.values()],initialisers=nodes.filter(n=>n.action.command==='install');
            assert.equal(initialisers.length,2);
            assert.deepEqual(initialisers.map(n=>n.action.directory).sort(),[canonical(projectRoot),canonical(other)].sort());
            const completed=new Set();
            const result=valueOrThrow(await runExecutionPlan(p,async n=>{
                if(n.action.command==='install')completed.add(n.action.directory);
                else if(n.action.command!=='standalone')assert.ok(completed.has(n.action.directory));
                return value({kind:'exited',code:0});
            },4));
            assert.equal(result.succeeded,true);
            assert.equal(completed.size,2);
        }
        const manual=valueOrThrow(expandScriptComposition('initEnvironment',[a,b,c],{paths:fixturePaths,sameScriptData,platform}));
        assert.equal(manual.candidates.filter(n=>n.action.kind==='ready').length,2);
    }
});

test('initialisation failure blocks dependent work, while unrelated projects can execute',async()=>{
    for(const {fixturePaths,projectRoot,platform} of initialisationFixtures){
        const resolveProject=fixturePaths.resolve;
        const projectMember=(name,scripts)=>({...member(name,scripts),projectDirectory:projectRoot,directory:resolveProject(projectRoot,name)});
        const scripts={
            main:fragment(['script:compile','script:test']),
            compile:fragment('global:compile',{requiresInit:true}),
            test:fragment('global:test',{requiresInit:true}),
            initEnvironment:fragment({command:'global:install',stopOnError:false})
        };
        const a=projectMember('a',scripts),other=resolveProject(projectRoot,'other'),b={...projectMember('b',scripts),projectDirectory:other,directory:resolveProject(other,'b')};
        const p=valueOrThrow(normaliseExecutionPlan(fixturePaths,valueOrThrow(expandScriptComposition('main',[a,b],{paths:fixturePaths,sameScriptData,platform}))));
        const visited=[];
        const result=valueOrThrow(await runExecutionPlan(p,async n=>{
            visited.push([n.action.directory,n.action.command]);
            return value({kind:'exited',code:n.action.directory===canonical(projectRoot)?9:0});
        },4));
        assert.equal(result.succeeded,false);
        assert.deepEqual(visited.filter(([directory])=>directory===canonical(projectRoot)),[[canonical(projectRoot),'install']]);
        assert.deepEqual(visited.filter(([directory])=>directory===canonical(other)).map(([,command])=>command),['install','compile','test']);
        assert.equal(result.results.filter(r=>r.kind==='blocked').length,2);
    }
});


test('guarded or absent work does not initialise; missing or recursive initialisers are errors',()=>{
    const requires=fragment('global:compile',{requiresInit:true});
    const init=fragment('global:install');
    assert.match(expand({main:requires}).errors[0],/initEnvironment is not defined/);
    assert.match(expand({main:requires,initEnvironment:fragment('global:install',{requiresInit:true})}).errors[0],/cannot require/);
    assert.match(expand({main:requires,initEnvironment:fragment('script:main')}).errors[0],/cannot require/);
    assert.match(expand({main:fragment(['script:initEnvironment','script:child']),child:requires,initEnvironment:init}).errors[0],/instead of an explicit/);
    const p=valueOrThrow(plan({main:fragment({command:'global:compile',guard:false},{requiresInit:true})}));
    assert.equal(p.graph.nodes.size,0);
    const ordinary=valueOrThrow(plan({main:fragment('global:compile'),initEnvironment:init}));
    assert.equal(ordinary.graph.nodes.size,1);
    const a=member('a',{main:requires,initEnvironment:init}),b=member('b',{main:requires,initEnvironment:fragment('global:other')});
    assert.match(expandScriptComposition('main',[a,b],{paths,sameScriptData,platform:'linux'}).errors[0],/conflicting initEnvironment/);
});
