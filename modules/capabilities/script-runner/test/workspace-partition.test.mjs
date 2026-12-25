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
