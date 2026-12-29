import {test} from 'node:test';
import type {TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,rm,access} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import {runCli} from '../test-support/cli-fixture';
import {nativeCommandServices} from '../src/commands';
import type {CommandServices} from '../src/commands';

interface Cell {actual?:number;limit?:number;state:string}
interface Row {name:string;modules:number;cells:Cell[];production?:{functions:number;ccPer100:number|null};test?:{functions:number;ccPer100:number|null}}
interface View {
    status:boolean;columns:{metric:string;category?:string}[];components:Row[];modules:Row[];
    improvements:{scope:string;metric:string;actual:number;baseline:number}[];
    problems:{scope?:string;reason?:string}[];hotspots:{location:string;value:number;metric:string}[];
}
const viewOf=(stdout:string)=>JSON.parse(stdout) as View;
const cell=(view:View,row:Row,metric:string,category?:string)=>row.cells[view.columns.findIndex(c=>c.metric===metric&&c.category===category)]!;
const row=(rows:Row[],name:string)=>rows.find(r=>r.name===name)!;
async function fixture(t:TestContext){
    const root=await mkdtemp(join(tmpdir(),'laoban-quality-view-'));t.after(()=>rm(root,{recursive:true,force:true}));
    const put=async(file:string,data:unknown)=>{const path=join(root,file);await mkdir(dirname(path),{recursive:true});await writeFile(path,typeof data==='string'?data:JSON.stringify(data));};
    await put('.laoban/laoban.yaml',{name:'quality-demo'});
    await put('.laoban/components.yaml',{core:{dependsOn:[]},other:{dependsOn:[]},empty:{dependsOn:[]}});
    const descriptor=(name:string,component:string)=>({name,component,language:'typescript'});
    await put('a/module.laoban.yaml',descriptor('a','core'));
    await put('b/module.laoban.yaml',descriptor('b','other'));
    const branches=Array.from({length:12},(_,i)=>'if (n === '+i+') return '+i+';').join('\n');
    await put('a/src/index.ts','export function pain(n:number){\n'+branches+'\nreturn -1;\n}');
    await put('b/src/index.ts','import fs from "node:fs";\nexport class Bad {}');
    await put('b/test/legacy.test.js','export const old = 1;');
    const config={architecture:{hexagonal:{enforcement:'ratchet',values:{core:2,other:0,empty:0,'@workspace':0}},
        'language-conformance':{enforcement:'ratchet',values:{core:0,other:1,empty:0,'@workspace':0}},
        'no-classes':{enforcement:'gate'}},
        complexity:{'cyclomatic-complexity':{enforcement:'ratchet',values:{'production:core':5,'production:other':0,'production:empty':0,'test:core':0,'test:other':0,'test:empty':0}},
            'file-length':{enforcement:'monitor'}}};
    await put('.laoban/metrics.yaml',config);
    const status=(args:string[]=[],overrides:Partial<CommandServices>={})=>runCli(root,['admin','quality','status',...args],overrides);
    return {root,put,status,config};
}

test('component heat map uses the shared verdict, actual limits, declared empty rows and density; drill-down never narrows enforcement',async t=>{
    const {root,status}=await fixture(t);
    const before=await readFile(join(root,'.laoban/metrics.yaml'),'utf8');
    const native=nativeCommandServices(()=>{},()=>{});
    let architecture=0,complexity=0;
    const result=await status(['--json'],{architectureLanguages:()=>{architecture++;return native.architectureLanguages!();},
        complexityLanguages:()=>{complexity++;return native.complexityLanguages!();}});
    assert.equal(result.status,1);assert.equal(architecture,1);assert.equal(complexity,1);
    const view=viewOf(result.stdout),core=row(view.components,'core'),other=row(view.components,'other'),empty=row(view.components,'empty');
    assert.deepEqual(cell(view,core,'hexagonal'),{actual:0,limit:2,state:'pass'});
    assert.equal(cell(view,other,'hexagonal').state,'error');
    assert.deepEqual(cell(view,core,'cyclomatic-complexity','production'),{actual:3,limit:5,state:'warning'});
    assert.equal(core.production!.ccPer100,300);assert.equal(empty.modules,0);
    assert.equal(empty.production!.ccPer100,null);
    assert.deepEqual(cell(view,row(view.components,'@workspace'),'cyclomatic-complexity','production'),{state:'na'});
    assert.ok(view.improvements.some(x=>x.scope==='core'&&x.metric==='hexagonal'&&x.baseline===2&&x.actual===0));
    assert.equal(view.columns.some(x=>x.metric==='file-length'),false);
    const selected=await status(['--json','--component','^core$','--top','1','--full']);
    const detail=viewOf(selected.stdout);
    assert.equal(selected.status,1);assert.deepEqual(detail.components.map(x=>x.name),['core']);
    assert.deepEqual(detail.modules.map(x=>x.name),['a']);
    assert.equal(detail.columns.some(x=>x.metric==='file-length'),true);
    assert.deepEqual(cell(detail,detail.modules[0]!,'cyclomatic-complexity','production'),{actual:3,state:'warning'});
    assert.ok(detail.hotspots.some(x=>x.metric==='cyclomatic-complexity'&&x.value===13&&x.location.includes('a/src/index.ts')));
    assert.ok(detail.problems.some(x=>x.scope==='other'));
    assert.deepEqual(detail.improvements,view.improvements);
    assert.equal(await readFile(join(root,'.laoban/metrics.yaml'),'utf8'),before);
    await assert.rejects(access(join(root,'.laoban/metrics-result.json')));
});

test('missing evidence is unknown rather than clean, including module rows and density',async t=>{
    const {status}=await fixture(t);
    const result=await status(['--component','core','--json'],{complexityLanguages:()=>new Map()});
    assert.equal(result.status,1);
    const view=viewOf(result.stdout);
    assert.deepEqual(cell(view,view.components[0]!,'cyclomatic-complexity','production'),{state:'unknown'});
    assert.deepEqual(cell(view,view.modules[0]!,'cyclomatic-complexity','production'),{state:'unknown'});
    assert.equal(view.modules[0]!.production,undefined);
    assert.ok(view.problems.some(x=>x.reason?.includes('No complexity acquisition')));
    assert.ok(!view.improvements.some(x=>x.metric==='cyclomatic-complexity'));
});

test('text status has clear unavailable and regression markers, opt-in colour, clipboard and validated filters',async t=>{
    const {status}=await fixture(t);
    const copied:string[]=[];
    const plain=await status(['--clip'],{copyToClipboard:async s=>{copied.push(s);}});
    assert.equal(plain.status,1);assert.match(plain.stdout,/Quality status: FAIL/);
    assert.match(plain.stdout,/1\/0!/);assert.match(plain.stdout,/CC\/100 FN/);
    assert.deepEqual(copied,[plain.stdout]);assert.doesNotMatch(plain.stdout,/\u001b\[/);
    assert.ok(plain.stdout.endsWith('Inspect a component: laoban admin quality status --component core\n'));
    const detailText=await status(['--component','core']);
    assert.doesNotMatch(detailText.stdout,/Inspect a component:/);
    const json=await status(['--json']);
    assert.doesNotMatch(json.stdout,/Inspect a component:/);
    const color=await status(['--color']);
    assert.match(color.stdout,/\u001b\[31m/);
    assert.equal(color.stdout.replace(/\u001b\[\d+m/g,''),plain.stdout);
    const invalid=await status(['--component','[']);
    assert.notEqual(invalid.status,0);assert.match(invalid.stderr,/invalid regex/);
    const missing=await status(['--module','nonexistent']);
    assert.equal(missing.status,1);assert.match(missing.stdout,/No modules match/);
    const hidden=await status(['--component','core','--top','0','--json']);
    assert.deepEqual(viewOf(hidden.stdout).hotspots,[]);
});

test('canonical quality check and ratchet reuse the legacy handlers, old paths stay hidden',async t=>{
    const {root,put,config}=await fixture(t);
    await put('b/src/index.ts','export const ok=1;');
    const before=await readFile(join(root,'.laoban/metrics.yaml'),'utf8');
    const old=await runCli(root,['admin','metrics','check','--json']);
    const current=await runCli(root,['admin','quality','check','--json']);
    assert.equal(old.status,0,old.stderr);assert.deepEqual(current,old);
    const help=await runCli(root,['admin','quality','--help']);
    assert.match(help.stdout,/status/);assert.match(help.stdout,/check/);assert.match(help.stdout,/ratchet/);
    const legacy=await runCli(root,['admin','metrics','--help']);
    assert.doesNotMatch(legacy.stdout,/Measure and enforce configured|Explicitly maintain ratchet/);
    const check=await runCli(root,['admin','quality','check','--component','core','--top','0']);
    assert.equal(check.status,0,check.stderr);assert.match(check.stdout,/Selected complexity presentation only/);
    assert.equal(await readFile(join(root,'.laoban/metrics.yaml'),'utf8'),before);
    const tightened=await runCli(root,['admin','quality','ratchet','--tighten']);
    assert.equal(tightened.status,0,tightened.stderr);assert.match(tightened.stdout,/core.*2 -> 0/);
    const repeat=await runCli(root,['admin','metrics','ratchet','--tighten']);
    assert.equal(repeat.status,0,repeat.stderr);assert.match(repeat.stdout,/baselines unchanged/);
    assert.notEqual(await readFile(join(root,'.laoban/metrics.yaml'),'utf8'),JSON.stringify(config));
});
