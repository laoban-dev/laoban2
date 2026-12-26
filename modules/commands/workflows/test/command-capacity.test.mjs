import {createRequire} from 'node:module';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {join} from 'node:path';
import {writeFile,stat,readFile,cp} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {fixture,ok} from '../test-support/failing-fixture.mjs';
import {runCli} from '../test-support/cli-fixture.mjs';
const require=createRequire(import.meta.url);
const {nativeCommandServices}=require('../test-support/commands.cjs');

test('CLI uses injected executor capacity for actual independent producers, archives and metrics',async t=>{
    const {root,config,store}=await fixture(t,{changes:async()=>({kind:'all',reason:'fixture'})});
    const command='global:node producer.cjs ${validationModuleNames|join(" ")}';
    await writeFile(join(config,'laoban.yaml'),JSON.stringify({name:'fixture',scripts:{
        verify:{description:'Independent workspace verification',script:{command,commandPartition:true,guard:'${hasValidationModules}',
            result:[{scope:'workspace',source:'execution'},{scope:'modules',file:'report.json',clean:{file:'report.json'},
                archive:'.laoban/results/${workspaceModuleOffset}/report.json',extractor:'jq',extract:'{status: .success, metrics: {tests: .tests}, profile: {durationMs: .duration}}'}]}}
    }}));
    await writeFile(join(root,'producer.cjs'),`const fs=require('node:fs');
for(const module of process.argv.slice(2)){
    fs.writeFileSync('ran-'+module,'yes',{flag:'wx'});
    fs.writeFileSync('modules/'+module+'/report.json',JSON.stringify({success:true,tests:1,duration:10}));
}`);
    const native=nativeCommandServices(()=>{},()=>{}).executors;
    const budget='node producer.cjs a b'.length,seen=[];
    const executors={...native,commandCapacity:(executor,request)=>{
        assert.equal(executor,'shell');seen.push(request.command);
        return {value:request.command.length<=budget};
    }};
    const run=(...args)=>runCli(root,args,{executors,changes:async()=>({kind:'all',reason:'fixture'})});
    const dry=await run('verify','--build','--dry-run','--json');
    assert.equal(dry.code,0,dry.stderr);
    const nodes=JSON.parse(dry.stdout).nodes;
    assert.ok(nodes.length>1);
    assert.ok(nodes.every(n=>n.action.command.length<=budget));
    assert.deepEqual(nodes.flatMap(n=>n.action.validationMembers).sort(),['a','b','c','d','e','f']);
    assert.ok(seen.some(c=>c.length>budget));
    await assert.rejects(stat(join(config,'sessions')),{code:'ENOENT'});
    const done=await run('verify','--build');
    assert.equal(done.code,0,done.stderr+'\n'+done.stdout);
    for(const name of ['a','b','c','d','e','f']){
        assert.ok((await stat(join(root,'ran-'+name))).isFile());
        assert.ok((await stat(join(config,'results','modules',name,'report.json'))).isFile());
    }
    const statuses=ok(await store.readStatus()).filter(r=>r.script==='verify');
    const modules=statuses.filter(r=>r.attribution?.module);
    assert.equal(modules.length,6);
    assert.ok(modules.every(r=>r.succeeded&&r.metrics.tests===1));
    const producers=statuses.filter(r=>r.attribution?.module===null);
    assert.equal(producers.length,nodes.length);
    const profiles=ok(await store.readProfile()).filter(r=>r.script==='verify'&&r.attribution?.module===null);
    assert.equal(profiles.length,nodes.length);
    assert.equal(new Set(profiles.map(r=>r.workspaceStep)).size,1);
    const elapsed=Math.max(...profiles.map(r=>r.startedNs+r.durationNs))-Math.min(...profiles.map(r=>r.startedNs));
    const metrics=await run('admin','metrics','--session',producers[0].session,'--script','verify','--json');
    assert.equal(metrics.code,0,metrics.stderr);
    assert.equal(JSON.parse(metrics.stdout).rows.find(r=>r.directory==='.'&&r.kind==='execution').durationNs,elapsed);
});

test('real ordered workspace producers obey links in both directions, close build selection and preserve exact failure retries',async t=>{
    const {root,config,store}=await fixture(t,{changes:async()=>({kind:'all',reason:'fixture'})});
    const scripts=Object.fromEntries([['forward',true],['reverse','reverse']].map(([direction,linksOrder])=>[direction,{
        description:'Ordered workspace producer',commandPartition:true,linksOrder,
        script:{command:'global:node ordered.cjs '+direction+' ${validationModuleNames|join(" ")}',guard:'${hasValidationModules}',
            result:[{scope:'workspace',source:'execution'},{scope:'modules',file:'report.json',clean:{file:'report.json'},
                archive:'.laoban/results/${workspaceModuleOffset}/report.json',extractor:'jq',extract:'{status: .success, metrics: {tests: .tests}, profile: {durationMs: .duration}}'}]}
    }]));
    await writeFile(join(config,'laoban.yaml'),JSON.stringify({name:'fixture',scripts}));
    await writeFile(join(root,'ordered.cjs'),`const fs=require('node:fs');
const [direction,...names]=process.argv.slice(2);
const prereqs=direction==='forward'?{b:'a',c:'b',d:'c'}:{a:'b',b:'c',c:'d'};
for(const name of names){
    if(prereqs[name]&&!fs.existsSync(direction+'-'+prereqs[name]))throw Error('Missing prerequisite for '+name);
    fs.writeFileSync(direction+'-'+name,'yes',{flag:'wx'});
    fs.writeFileSync('modules/'+name+'/report.json',JSON.stringify({success:true,tests:1,duration:10}));
}`);
    const native=nativeCommandServices(()=>{},()=>{}).executors;
    const executors={...native,commandCapacity:(_,request)=>({value:request.command.split(' ').length<=5})};
    const run=(...args)=>runCli(root,args,{executors,changes:async()=>({kind:'all',reason:'fixture'})});
    const dry=async(...args)=>{
        const result=await run(...args,'--dry-run','--json');assert.equal(result.code,0,result.stderr);return JSON.parse(result.stdout);
    };
    const members=plan=>plan.nodes.flatMap(n=>n.action.validationMembers??[]).sort();
    for(const [direction,selected] of [['forward','d'],['reverse','a']]){
        const plan=await dry(direction,'--build','-m','^'+selected+'$');
        assert.deepEqual(members(plan),['a','b','c','d']);
        const all=await dry(direction,'--build');
        assert.deepEqual(members(all),['a','b','c','d','e','f']);
        assert.ok(all.nodes.every(n=>n.action.command.split(' ').length<=5));
        const result=await run(direction,'--build');
        assert.equal(result.code,0,result.stderr+'\n'+result.stdout);
        const records=ok(await store.readStatus()).filter(r=>r.script===direction&&r.attribution?.module);
        assert.equal(records.length,6);
        assert.ok(records.every(r=>r.succeeded&&r.metrics.tests===1));
        const profiles=ok(await store.readProfile()).filter(r=>r.script===direction&&r.attribution?.module===null);
        assert.equal(profiles.length,all.nodes.length);
        assert.equal(new Set(profiles.map(r=>r.workspaceStep)).size,1);
        const elapsed=Math.max(...profiles.map(r=>r.startedNs+r.durationNs))-Math.min(...profiles.map(r=>r.startedNs));
        const metrics=await run('admin','metrics','--session',records[0].session,'--script',direction,'--json');
        assert.equal(metrics.code,0,metrics.stderr);
        assert.equal(JSON.parse(metrics.stdout).rows.find(r=>r.directory==='.'&&r.kind==='execution').durationNs,elapsed);
        for(const name of ['a','b','c','d','e','f']){
            assert.ok((await stat(join(root,direction+'-'+name))).isFile());
            assert.ok((await stat(join(config,'results','modules',name,'report.json'))).isFile());
        }
        // Retry only the two failed endpoints, preserving their transitive ordering.
        // The fixture clock is 2026; ensure retry records are newer than real runs.
        // Status writers use finishedAt, so a fresh future timestamp is required.
        const future='2099-01-01T00:00:00.000Z';
        for(const name of ['a','d'])await store.appendStatus({schemaVersion:1,session:'2099-01-01-003-check',instance:direction+'-'+name,invocation:direction,script:direction,step:1,
            directory:'modules/'+name,finishedAt:future,succeeded:false,exitCode:1,errors:['failure'],warnings:[],attribution:{project:'fixture',module:name,component:null}},'modules/'+name);
        const retry=await dry(direction,'--failing');
        assert.deepEqual(members(retry),['a','d']);
        const a=retry.nodes.find(n=>n.members.includes('a')),d=retry.nodes.find(n=>n.members.includes('d'));
        assert.ok(retry.edges.some(e=>e.from===(direction==='forward'?d:a).id&&e.to===(direction==='forward'?a:d).id));
    }
    assert.deepEqual(members(await dry('forward','--build','-m','^a$','--links-order','reverse')),['a','b','c','d']);
    assert.deepEqual(members(await dry('reverse','--build','-m','^a$','--links-order','none')),['a']);
});

test('standard bundles split real pnpm build and test commands when inventory is unavailable without widening selection or duplicating reports', {timeout:60000},async t=>{
    const {root,config,store,add}=await fixture(t);
    // Use the shipped bundle (also used by init and migration), regardless
    // of local self-host profiling experiments.
    await cp(fileURLToPath(new URL('../../../../demos/typescript/.laoban/bundles/typescript.yaml',import.meta.url)),join(config,'typescript.yaml'));
    await writeFile(join(root,'package.json'),JSON.stringify({name:'fixture',private:true}));
    await writeFile(join(root,'pnpm-workspace.yaml'),'packages:\n  - modules/*\n');
    await writeFile(join(config,'config.yaml'),'localWorkers: 3\npnpmWorkspaceConcurrency: 2\nnodeTestConcurrency: 1\n');
    const enabled=['a','b','c','d','e'],all=[...enabled,'f'];
    for(const [i,name] of all.entries()){
        const dir=join(root,'modules',name),prereq=i>0&&i<4?all[i-1]:null;
        if(name==='f'){
            const descriptor=JSON.parse(await readFile(join(dir,'module.laoban.yaml'),'utf8'));
            await writeFile(join(dir,'module.laoban.yaml'),JSON.stringify({...descriptor,compile:false,test:false}));
        }
        await writeFile(join(dir,'package.json'),JSON.stringify({name,private:true,version:'1.0.0',scripts:{build:'node compile.cjs',test:'node test.cjs'},
            ...(prereq?{dependencies:{[prereq]:'workspace:*'}}:{})}));
        await writeFile(join(dir,'compile.cjs'),`const fs=require('node:fs');
const prereq=${JSON.stringify(prereq)};
if(prereq&&!fs.existsSync('../../built-'+prereq))throw Error('Missing build prerequisite '+prereq);
fs.writeFileSync('../../built-${name}','yes',{flag:'wx'});
fs.writeFileSync('tsc-results.txt','Files: 2\\nTotal time: 0.1s\\n');`);
        await writeFile(join(dir,'test.cjs'),`const fs=require('node:fs');
fs.writeFileSync('../../tested-${name}','yes',{flag:'wx'});
fs.writeFileSync('test-results.json',JSON.stringify({success:true,duration_ms:10,counts:{tests:2,passed:2,failed:0,skipped:0,todo:0,cancelled:0,suites:0}}));`);
        await store.appendProfile({schemaVersion:1,session:'2000-01-01-001-check',instance:name,invocation:'check',script:'test',step:2,
            directory:'modules/'+name,finishedAt:'2000-01-01T00:00:00.000Z',durationNs:(name==='e'?9000:100)*1e6,attribution:{project:'fixture',module:name,component:null}},'modules/'+name);
    }
    const native=nativeCommandServices(()=>{},()=>{}).executors;
    let restricted=false,changes={kind:'all',reason:'fixture'};
    const rejected=[];
    // The real adapter decides fit from the entire command. Simulate a
    // small host budget: two ordinary filters fit, five do not.
    const budgets={compile:0,test:0};
    const executors={...native,commandCapacity:(executor,request)=>{
        assert.equal(executor,'shell');
        if(!restricted)return {value:true};
        const kind=request.command.includes(' run build')?'compile':'test';
        const fits=request.command.length<=budgets[kind];
        if(!fits)rejected.push(request.command);
        return {value:fits};
    }};
    // Exercise the inclusion-only fallback; the exclusion suite covers verified native inventories.
    const run=(...args)=>runCli(root,args,{executors,changes:async()=>changes,workspaceSelectionDirectories:async()=>undefined});
    const dry=async(...args)=>{
        const result=await run(...args,'--dry-run','--json');assert.equal(result.code,0,result.stderr);
        return JSON.parse(result.stdout);
    };
    const producers=p=>{
        const initialisers=p.nodes.filter(n=>n.path[0]?.script==='initEnvironment');
        assert.equal(initialisers.length,1);
        assert.equal(initialisers[0].action.command,'pnpm install');
        return p.nodes.filter(n=>n.target.scope==='workspace'&&n.path[0]?.script!=='initEnvironment');
    };
    const compiled=producers(await dry('compile','--build'));
    assert.equal(compiled.length,1);
    assert.deepEqual(compiled[0].action.validationMembers,enabled);
    const tests=producers(await dry('test','--build'));
    assert.deepEqual(tests.map(n=>n.action.validationMembers),[['e'],['a','b','c','d']]);
    const filterLength=' --filter "./modules/a"'.length;
    budgets.compile=compiled[0].action.command.length-3*filterLength;
    budgets.test=tests[1].action.command.length-2*filterLength;
    restricted=true;
    for(const script of ['compile','test']){
        const plan=await dry(script,'--build'),commands=producers(plan);
        assert.ok(commands.length>1);
        assert.deepEqual(commands.flatMap(n=>n.action.validationMembers).sort(),enabled);
        for(const n of commands){
            assert.ok(n.action.command.length<=budgets[script]);
            assert.deepEqual(n.action.reports.map(r=>r.module),n.action.validationMembers);
            for(const name of all)assert.equal(n.action.command.includes('"./modules/'+name+'"'),n.action.validationMembers.includes(name));
        }
        if(script==='compile'){
            for(const [a,b] of [['b','a'],['c','b'],['d','c']]){
                const from=commands.find(n=>n.action.validationMembers.includes(a)),to=commands.find(n=>n.action.validationMembers.includes(b));
                if(from.id===to.id)assert.equal(from.nativeLinksOrder,true);
                else assert.ok(plan.edges.some(e=>e.from===from.id&&e.to===to.id));
            }
        }else assert.ok(commands.some(n=>n.action.validationMembers.join()==='e'),'slow group remains isolated');
    }
    assert.ok(rejected.length>=2);
    changes={kind:'paths',baseline:'working-tree',paths:['modules/b/input.ts']};
    for(const script of ['compile','test']){
        assert.deepEqual(producers(await dry(script)).flatMap(n=>n.action.validationMembers).sort(),['b','c','d']);
        assert.deepEqual(producers(await dry(script,'--build','-m','^d$')).flatMap(n=>n.action.validationMembers),['d']);
        for(const name of ['a','d','f'])await add(name,script,false);
        assert.deepEqual(producers(await dry(script,'--failing')).flatMap(n=>n.action.validationMembers).sort(),['a','d']);
    }
    const reverse=await dry('compile','--build','-m','^a$','--links-order','reverse');
    const rev=producers(reverse);
    assert.deepEqual(rev.flatMap(n=>n.action.validationMembers).sort(),['a','b','c','d']);
    for(const [a,b] of [['a','b'],['b','c'],['c','d']])
        assert.ok(reverse.edges.some(e=>e.from===rev.find(n=>n.members.includes(a)).id&&e.to===rev.find(n=>n.members.includes(b)).id));
    for(const [script,marker,file,metric] of [['compile','built','tsc-results.txt','files'],['test','tested','test-results.json','tests']]){
        const result=await run(script,'--build');assert.equal(result.code,0,result.stdout+'\n'+result.stderr);
        for(const name of enabled){
            assert.ok((await stat(join(root,marker+'-'+name))).isFile());
            assert.ok((await stat(join(config,'results','modules',name,file))).isFile());
        }
        await assert.rejects(stat(join(root,marker+'-f')),{code:'ENOENT'});
        await assert.rejects(stat(join(config,'results','modules','f',file)),{code:'ENOENT'});
        const records=ok(await store.readStatus()).filter(r=>r.script===script&&r.session!=='2026-01-01-001-check'&&r.attribution?.module);
        assert.equal(records.length,enabled.length);
        assert.ok(records.every(r=>r.succeeded&&r.metrics[metric]===2));
        const metrics=await run('admin','metrics','--script',script,'--session',records[0].session,'--json');
        assert.equal(metrics.code,0,metrics.stderr);
        assert.equal(JSON.parse(metrics.stdout).totals[0].metrics[metric],2*enabled.length);
    }
});

test('failed ordered batches all retain their own status, profile and report; logical check stops at barrier',async t=>{
    const {root,config,store}=await fixture(t,{changes:async()=>({kind:'all',reason:'fixture'})});
    const names=['a','b','c','d','e','f'];
    await writeFile(join(config,'laoban.yaml'),JSON.stringify({name:'fixture',scripts:{
        check:{description:'Check',script:['script:compile','script:test']},
        compile:{description:'Compile',script:{
            command:'global:node failing-producer.cjs ${validationModuleNames|join(" ")}',
            commandPartition:true,linksOrder:true,guard:'${hasValidationModules}',
            result:[{scope:'workspace',source:'execution'},{scope:'modules',file:'report.json',clean:{file:'report.json'},
                archive:'.laoban/results/${workspaceModuleOffset}/report.json',extractor:'jq',
                extract:'{status: .success, errors: .errors, metrics: {compileErrors: .errorsCount}, profile: {durationMs: .duration}}'}]
        }},
        test:{description:'Test',script:'global:node -e "throw Error(\'test should not run\')"'}
    }}));
    await writeFile(join(root,'failing-producer.cjs'),`const fs=require('node:fs');
const [name]=process.argv.slice(2);
const fail=['a','c','e'].includes(name);
const prerequisite={b:'a',c:'b',d:'c'}[name];
if(prerequisite&&!fs.existsSync('ran-'+prerequisite))throw Error('Order violated for '+name);
fs.writeFileSync('ran-'+name,'yes',{flag:'wx'});
fs.writeFileSync('modules/'+name+'/report.json',JSON.stringify({
    success:!fail,errors:fail?['compiler error '+name]:[],errorsCount:fail?1:0,duration:10
}));
process.exitCode=fail?7:0;`);
    const native=nativeCommandServices(()=>{},()=>{}).executors;
    const executors={...native,commandCapacity:(_,request)=>({value:request.command.split(' ').length<=3})};
    const r=await runCli(root,['check','--build'],{executors,changes:async()=>({kind:'all',reason:'fixture'})});
    assert.equal(r.code,1,r.stderr+'\n'+r.stdout);
    for(const name of names){
        assert.ok((await stat(join(root,'ran-'+name))).isFile());
        assert.ok((await stat(join(config,'results','modules',name,'report.json'))).isFile());
    }
    const statuses=ok(await store.readStatus());
    const modules=statuses.filter(r=>r.script==='compile'&&r.attribution?.module);
    assert.equal(modules.length,6);
    assert.deepEqual(modules.filter(r=>!r.succeeded).map(r=>r.attribution.module).sort(),['a','c','e']);
    assert.equal(modules.reduce((sum,r)=>sum+r.metrics.compileErrors,0),3);
    const producers=statuses.filter(r=>r.script==='compile'&&r.attribution?.module===null);
    assert.equal(producers.length,6);
    assert.equal(producers.filter(r=>!r.succeeded).length,3);
    assert.equal(statuses.some(r=>r.script==='test'),false);
    const profiles=ok(await store.readProfile()).filter(r=>r.script==='compile'&&r.attribution?.module===null);
    assert.equal(profiles.length,6);
    assert.equal(new Set(profiles.map(r=>r.workspaceStep)).size,1);
    assert.match(r.stderr,/3 command\(s\) passed, 3 failed, 1 blocked/);
    const reportPath=r.stdout.match(/^Failure report: (.+)$/m)?.[1]?.trim();
    assert.ok(reportPath,r.stdout+r.stderr);
    const failure=await readFile(reportPath,'utf8');
    for(const name of ['a','c','e'])assert.match(failure,new RegExp('compiler error '+name));
    assert.doesNotMatch(failure,/aggregateOutcome|test should not run/);
});
