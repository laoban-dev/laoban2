import {createRequire} from 'node:module';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import pathsNative,{resolve} from 'node:path';
import {isDeepStrictEqual} from 'node:util';
const require=createRequire(import.meta.url);
const {valueOrThrow:ok}=require('@laoban/errors');
const {parseScriptFragments,resolveScript,standardExecutorSyntax}=require('@laoban/script-config');
const {defaultFunctions}=require('@laoban/template');
const {createGroupDictionary,selectWorkspaceMembers,validationMembers}=require('../src/composition-selection');
const {profilePartitions}=require('../src/workspace-partition');
const {createStepMaterialiser}=require('../src/composition-materialisation');
const {profileDurationKey}=require('../src/profile-partition');
const {expandScriptComposition}=require('../src/composition');
const root=resolve('fixture'),paths={...pathsNative,windowsIsAbsolute:pathsNative.win32.isAbsolute};
const names=['a','b','c','d'],policy={slowFactor:4,minimumMs:5000};
const make={mode:'make',clean:false},build={mode:'build',clean:false},failing={mode:'failing',clean:false};
const report={scope:'modules',file:'report.json',clean:{file:'report.json'},archive:'.laoban/results/${workspaceModuleOffset}/report.json',extractor:'jq',extract:'{}'};
const command='global:tool ${selectedModuleNames|join(",")} --validate ${validationModuleNames|join(",")}';
const makeGroup=(step={},disabled=new Set())=>{
    const scripts=ok(parseScriptFragments('fixture',{check:{description:'check',script:{command,guard:'${hasValidationModules}',result:[{scope:'workspace',source:'execution'},report],...step}}}));
    const script=ok(resolveScript(standardExecutorSyntax,'check',scripts.check));
    return {name:'check',id:17,script,members:names.map(name=>({name,directory:resolve(root,name),projectDirectory:root,
        variables:{module:{enabled:!disabled.has(name)}},programVariables:{},contributionNames:['common'],scripts,syntax:standardExecutorSyntax}))};
};
const config=(impacted,ms)=>({paths,platform:'linux',sameScriptData:isDeepStrictEqual,impactedModules:new Set(impacted),projectModuleNames:new Map([[root,new Set(names)]]),...(ms?{profileDurations:new Map(ms.map(([n,v])=>[profileDurationKey(n,'check',1),v]))}:{})});
const memberNames=members=>members.map(m=>m.name);
const select=" ${workspaceModules|filter('${item.module.enabled}')|map('${item.name}')} ".trim();

test('profile policy distinguishes unchanged membership from a real split, including unaffected reference timings',()=>{
    const g=makeGroup({profilePartition:policy}),step=g.script.steps[0];
    for(const intent of [make,failing]){
        const noHistory=config(['a','b']);
        assert.deepEqual(profilePartitions(g,step,noHistory,intent),{kind:'unchanged'});
        assert.deepEqual(memberNames(validationMembers(g,noHistory,intent)),['a','b']);
        assert.deepEqual(profilePartitions(g,step,config(['a','b'],[['a',100],['b',200]]),intent),{kind:'unchanged'});
        // Only one affected module: preserve broader membership and the original group id.
        assert.deepEqual(profilePartitions(g,step,config(['d'],[['a',100],['d',8000]]),intent),{kind:'unchanged'});
        const opts=config(['c','d'],[['a',100],['b',200],['c',8000],['d',9000]]);
        const split=profilePartitions(g,step,opts,intent);
        assert.equal(split.kind,'split');
        assert.deepEqual(split.groups.map(memberNames),[['d'],['c']]);
        const all=profilePartitions(g,step,opts,build);
        assert.deepEqual(all.groups.map(memberNames),[['d'],['c'],['a','b']]);
    }
    const withoutPolicy=makeGroup();
    assert.deepEqual(profilePartitions(withoutPolicy,withoutPolicy.script.steps[0],config(names,[['a',100],['d',8000]]),build),{kind:'unchanged'});
});

test('selection preserves original member order and warning order independently of materialisation',()=>{
    const g=makeGroup({},new Set(['b'])),opts=config(['a','b','d']);
    const dictionary=createGroupDictionary(opts,make),functions=new Map(defaultFunctions);
    functions.set('warn',()=>({warnings:['bind'],value:(_dict,v)=>({value:v,warnings:['evaluate']})}));
    const r=selectWorkspaceMembers(g,select.slice(0,-1)+'|warn}',dictionary,functions);
    assert.deepEqual(r.warnings,['bind','evaluate']);
    assert.deepEqual(memberNames(ok(r).included),['a','c','d']);
    assert.deepEqual(memberNames(ok(r).excluded),['b']);
    functions.set('reverseNames',()=>({value:(_dict,v)=>({value:[...v].reverse()})}));
    const reverse="${workspaceModules|map('${item.name}')|reverseNames}";
    assert.deepEqual(memberNames(ok(selectWorkspaceMembers(g,reverse,dictionary,functions)).included),names);
    for(const [selector,message] of [["${workspaceModules|map('outside')|warn}",'expected an array of distinct module names'],["${workspaceModules|filter('${item.name|equals(\"a\")}')|map('outside')}",'selection contains a module outside the workspace group']]){
        assert.deepEqual(selectWorkspaceMembers(g,selector,dictionary,functions).errors,[message]);
    }
    const wrapped=makeGroup({selectModules:select.slice(0,-1)+'|warn}',command:'global:${missing}'},new Set(['b']));
    const result=expandScriptComposition('check',wrapped.members,{...opts,functions});
    assert.deepEqual(result.warnings,['bind','evaluate']);
    assert.match(result.errors[0],/^check step 1.selectModules: check step 1 \(workspace\):/);
});

test('materialiser accepts an independent partition decision without a profile policy, reusing rendering, IDs and report/frontier construction',()=>{
    const g=makeGroup(),step=g.script.steps[0],opts=config(['a','d']);
    let next=30;
    const materialiser=createStepMaterialiser('check',opts,make,defaultFunctions,createGroupDictionary(opts,make),()=>next++);
    const call=[{step:2,script:'check'}];
    const unchanged=ok(materialiser.materialisePartitions(g,call,step,step.action,{kind:'unchanged'}));
    assert.equal(next,30);assert.equal(unchanged.candidates.length,1);
    assert.equal(unchanged.candidates[0].group,17);
    assert.deepEqual(unchanged.candidates[0].members,names);
    assert.deepEqual(unchanged.candidates[0].action.validationMembers,['a','d']);
    assert.deepEqual([...unchanged.entries.keys()],names);
    const split=ok(materialiser.materialisePartitions(g,call,step,step.action,{kind:'split',groups:[[g.members[3]],[g.members[0]]]}));
    assert.equal(next,32);
    assert.deepEqual(split.candidates.map(c=>[c.group,c.members,c.action.command,c.action.validationMembers,c.action.reports.map(r=>r.module)]),[
        [30,['d'],'tool d --validate d',['d'],['d']],
        [31,['a'],'tool a --validate a',['a'],['a']]
    ]);
    for(const c of split.candidates){
        const name=c.members[0],id=JSON.stringify(['check',call,1,c.group,null]);
        assert.equal(c.id,id);assert.equal(c.profilePartition,undefined);
        assert.deepEqual(split.entries.get(name),[id]);assert.deepEqual(split.exits.get(name),[id]);
        assert.equal(c.action.reports[0].definition.archive,'.laoban/results/'+name+'/report.json');
    }
    assert.deepEqual([...split.entries.keys()],['d','a']);assert.deepEqual(split.edges,[]);
});

test('materialisation validates report archives across independent partitions, not only within each producer',()=>{
    const g=makeGroup({result:[{...report,archive:'.laoban/results/shared.json'}]}),step=g.script.steps[0],opts=config(names);
    let next=30;
    const materialiser=createStepMaterialiser('check',opts,build,defaultFunctions,createGroupDictionary(opts,build),()=>next++);
    const result=materialiser.materialisePartitions(g,[],step,step.action,{kind:'split',groups:[[g.members[0]],[g.members[1]]]});
    assert.deepEqual(result.errors,['Conflicting report archives: .laoban/results/shared.json']);
});

const capacityConfig=(impacted,limit,ms)=>({...config(impacted,ms),commandCapacity:(executor,request)=>{
    assert.equal(executor,'shell');assert.equal(request.directory.replaceAll('\\','/'),root.replaceAll('\\','/'));
    return {value:request.command.length<=limit};
}});
const ready=exp=>exp.candidates.filter(c=>c.action.kind==='ready');
test('capacity splits a large technology-neutral command and attributes each module exactly once',()=>{
    const g=makeGroup({commandPartition:true,command:'global:mvn -pl "${validationModuleNames|join(",")}" verify'});
    const members=Array.from({length:270},(_,i)=>({...g.members[0],name:'project-'+String(i).padStart(3,'0'),directory:resolve(root,'project-'+String(i).padStart(3,'0'))}));
    const all=memberNames(members),opts={...capacityConfig(all,200),intent:build,projectModuleNames:new Map([[root,new Set(all)]])};
    const exp=ok(expandScriptComposition('check',members,opts)),groups=ready(exp);
    assert.ok(groups.length>1);
    assert.deepEqual(groups.flatMap(c=>c.members),all);
    assert.equal(new Set(groups.map(c=>c.id)).size,groups.length);
    for(const c of groups){
        assert.equal(c.action.command,'mvn -pl "'+c.members.join(',')+'" verify');
        assert.ok(c.action.command.length<=200);
        assert.deepEqual(c.action.validationMembers,c.members);
        assert.deepEqual(c.action.reports.map(r=>r.module),c.members);
    }
    assert.equal(new Set(groups.flatMap(c=>c.action.reports.map(r=>r.definition.archive))).size,270);
    assert.deepEqual(ok(expandScriptComposition('check',[...members].reverse(),opts)),exp);
});

test('capacity respects make/build/failing selection, keeps skipped frontiers, and refines profile groups',()=>{
    const g=makeGroup({commandPartition:true,profilePartition:policy,selectModules:select});
    for(const intent of [make,failing]){
        const exp=ok(expandScriptComposition('check',g.members,{...capacityConfig(['a','d'],21),intent}));
        assert.deepEqual(ready(exp).flatMap(c=>c.action.validationMembers),['a','d']);
        assert.deepEqual(ready(exp).flatMap(c=>c.action.reports.map(r=>r.module)),['a','d']);
        assert.deepEqual(exp.candidates.flatMap(c=>c.members).sort(),names);
    }
    const exp=ok(expandScriptComposition('check',g.members,{...capacityConfig(names,21,[['a',100],['b',200],['c',8000],['d',9000]]),intent:build}));
    assert.deepEqual(ready(exp).map(c=>c.members),[['d'],['c'],['a'],['b']]);
    assert.ok(ready(exp).every(c=>c.action.command.length<=21));
    const excluded=makeGroup({commandPartition:true,selectModules:select},new Set(['b']));
    assert.deepEqual(ready(ok(expandScriptComposition('check',excluded.members,{...capacityConfig(names,21),intent:build}))).flatMap(c=>c.action.validationMembers),['a','c','d']);
});

test('capacity is opt-in; accepted groups retain identity, no work does not render a command, and failures are explicit',()=>{
    const g=makeGroup({commandPartition:true}),opts={...capacityConfig(names,1000),intent:build};
    const accepted=ok(expandScriptComposition('check',g.members,opts));
    const original=ok(expandScriptComposition('check',makeGroup().members,{...opts,commandCapacity:()=>{throw Error('unexpected capacity call')}}));
    assert.deepEqual(accepted,original);
    assert.match(expandScriptComposition('check',g.members,{...config(names),intent:build}).errors[0],/port is unavailable/);
    assert.match(expandScriptComposition('check',g.members,{...capacityConfig(names,1),intent:build}).errors[0],/exceeds executor capacity for a/);
    assert.match(expandScriptComposition('check',g.members,{...opts,commandCapacity:()=>({errors:['unsupported executor']})}).errors[0],/unsupported executor/);
    assert.match(expandScriptComposition('check',g.members,{...opts,intent:{...build,linksOrder:'reverse'}}).errors[0],/does not yet support linksOrder/);
    const skipped=makeGroup({commandPartition:true,guard:false,command:'global:${missing}'});
    assert.equal(ready(ok(expandScriptComposition('check',skipped.members,{...opts,commandCapacity:()=>{throw Error('unexpected probe')}}))).length,0);
    const changing=makeGroup({commandPartition:true,guard:'${allValidationModules}'});
    assert.match(expandScriptComposition('check',changing.members,{...capacityConfig(names,21),intent:build}).errors[0],/changed step eligibility/);
});

test('capacity slices preserve per-member prerequisites and report collision safety',()=>{
    const script={description:'test',script:[{name:'before',command:'file:pwd'},{
        name:'middle',command,commandPartition:true,result:report},{name:'after',command:'file:pwd'}]};
    const scripts=ok(parseScriptFragments('fixture',{check:script}));
    const g=makeGroup(),opts={...capacityConfig(names,21),intent:build};
    const exp=ok(expandScriptComposition('check',g.members.map(m=>({...m,scripts})),opts));
    for(const c of exp.candidates.filter(c=>c.step===2)){
        const n=c.members[0],before=exp.candidates.find(x=>x.step===1&&x.target.module===n),after=exp.candidates.find(x=>x.step===3&&x.target.module===n);
        assert.ok(exp.edges.some(([from,to])=>from===c.id&&to===before.id));
        assert.ok(exp.edges.some(([from,to])=>from===after.id&&to===c.id));
    }
    const collision=makeGroup({commandPartition:true,result:[{...report,archive:'.laoban/results/shared.json'}]});
    assert.match(expandScriptComposition('check',collision.members,opts).errors[0],/Conflicting report archives/);
});

test('commandPartition is a boolean option with script defaults and step opt-out; unsafe combinations rejected',()=>{
    const resolve=script=>resolveScript(standardExecutorSyntax,'check',ok(parseScriptFragments('f',{check:{description:'test',...script}})).check);
    assert.deepEqual(ok(resolve({commandPartition:true,script:['global:tool',{command:'file:pwd',commandPartition:false}]})).steps.map(s=>s.policy.commandPartition),[true,false]);
    for(const step of ['file:pwd','script:other',{command:'global:tool',singleton:true},{command:'global:tool',linksOrder:true},{command:'global:tool',linksOrder:'reverse'},{command:'global:tool',result:{...report,scope:'workspace'}}])
        assert.match(resolve({commandPartition:true,script:step}).errors[0],/commandPartition/);
    assert.match(parseScriptFragments('f',{check:{description:'test',commandPartition:'yes',script:'global:tool'}}).errors[0],/expected boolean/);
});

test('a later executor can supply a different capacity rule without changing the planner',()=>{
    const syntax=new Map(standardExecutorSyntax).set('custom',{scope:'workspace',executor:'custom'});
    const scripts=ok(parseScriptFragments('fixture',{check:{description:'custom executor',script:{
        command:'custom:${validationModuleNames|join(",")}',commandPartition:true,directory:'build'}}}));
    const g=makeGroup(),calls=[];
    const result=ok(expandScriptComposition('check',g.members.map(m=>({...m,scripts,syntax})),{
        ...config(names),intent:build,commandCapacity:(executor,request)=>{
            assert.equal(executor,'custom');
            assert.equal(request.directory.replaceAll('\\','/'),resolve(root,'build').replaceAll('\\','/'));
            calls.push(request.command);
            return {value:request.command.split(',').length<=2};
        }
    }));
    assert.deepEqual(ready(result).map(c=>[c.action.executor,c.action.command]),[['custom','a,b'],['custom','c,d']]);
    assert.ok(calls.includes('a,b,c,d'));
});
