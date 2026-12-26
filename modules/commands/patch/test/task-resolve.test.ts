import {test} from 'node:test';
import assert from 'node:assert/strict';
import type {TestContext} from 'node:test';
import {rm,readFile,readdir,utimes} from 'node:fs/promises';
import {join} from 'node:path';
import {decodeArchive} from '@laoban/zip-io';
import {taskPatches} from '../src/task-activity';
import {parseManifest} from '../src';
import type {ChangeManifest,PatchServices,DeliveryHistoryRecord} from '../src';

interface CliResult {status:number;stdout:string;stderr:string}
type RunCli=(root:string,args:readonly string[],overrides?:Partial<PatchServices>)=>Promise<CliResult>;
interface Fixture {
    root:string;incoming:string;git:(...args:string[])=>string;sha:()=>string;
    put:(path:string,contents:string)=>Promise<void>;
    make:(name:string,overrides?:Partial<ChangeManifest>,file?:string,contents?:string)=>Promise<string>;
    ok:(...args:string[])=>Promise<string>;bad:(...args:string[])=>Promise<CliResult>;
}
const {deliveryFixture}=require('../test-support/delivery-fixture.mjs') as {deliveryFixture:(run:RunCli,t:TestContext,o?:{fail:boolean})=>Promise<Fixture>};
const {runCli}=require('../test-support/cli-fixture.mjs') as {runCli:RunCli};
interface Item {number:number;filename:string;state:string;session:string;archive?:string;resolution?:{copied:boolean}}
interface Task {id:string;history:{number:number;session:string;state:string;filename:string}[];resolutions:{copied:boolean;session:string}[]}
const status=async(f:Fixture)=>(JSON.parse(await f.ok('status','--json')) as {items:Item[];recent:{number:number}[]});
const taskStatus=async(f:Fixture,pattern?:string)=>{
    const r=await runCli(f.root,['task','status',...(pattern?[pattern]:[]),'--json']);
    assert.equal(r.status,0,r.stderr);return (JSON.parse(r.stdout) as {tasks:Task[]}).tasks;
};
const resolve=async(f:Fixture,select:string|undefined,copyToClipboard:NonNullable<PatchServices['copyToClipboard']>)=>
    runCli(f.root,['task','resolve',...(select?[select]:[])],{copyToClipboard});
const other={thread:{id:'migration',title:'Migration'},change:{id:'second',attempt:1}};
test('resolve defaults to the latest failure, -1 selects the previous, failed clipboard remains actionable',async t=>{
    const f=await deliveryFixture(runCli,t);
    const first=await f.make('first.zip'),second=await f.make('second.zip',other,'other.txt');
    await utimes(first,1,1);await utimes(second,2,2);
    await f.put('source.txt','human\n');await f.put('other.txt','human\n');f.git('add','.');f.git('commit','-qm','human');
    await f.bad('receive');
    const rows=(await status(f)).items,one=rows.find(r=>r.filename==='first.zip')!,two=rows.find(r=>r.filename==='second.zip')!;
    assert.ok(one.number>0&&two.number>0);assert.notEqual(one.number,two.number);
    assert.equal((await taskStatus(f))[0]?.id,'migration');
    assert.equal((await taskStatus(f,'review|migration')).length,2);
    const bad=await resolve(f,undefined,async()=>{throw Error('clipboard unavailable');});
    assert.notEqual(bad.status,0);assert.match(bad.stderr,/clipboard unavailable/);
    assert.equal((await status(f)).items.find(r=>r.number===two.number)?.resolution?.copied,false);
    const prompts:string[]=[];
    const copy=async(text:string)=>{prompts.push(text);};
    const previous=await resolve(f,'-1',copy);
    assert.equal(previous.status,0,previous.stdout+'\n'+previous.stderr);
    assert.match(prompts[0]!,/Patch #\d+: first.zip/);
    const latest=await resolve(f,undefined,copy);assert.equal(latest.status,0,latest.stderr);
    assert.match(prompts[1]!,/Patch #\d+: second.zip/);
    assert.match(latest.stdout,/Selected most recent outstanding failure/);
    assert.match(latest.stdout,/Upload current source ZIP:/);
    assert.match(await f.ok('status'),/Resolution requested \(clipboard prepared\)/);
    const task=(await taskStatus(f,'migration'))[0]!;
    assert.equal(task.resolutions.length,2);assert.equal(task.resolutions[0]?.copied,true);assert.equal(task.resolutions[1]?.copied,false);
    assert.ok(task.resolutions.every(r=>r.session.endsWith('-task-resolve')));
    assert.equal((await resolve(f,String(two.number),copy)).status,0);
    assert.equal(f.git('status','--porcelain'),'');
});
test('rebase refreshes source and preserves patch number, original materials and attempt-specific handover evidence',async t=>{
    const f=await deliveryFixture(runCli,t);
    const original=await f.make('old.zip');await f.put('source.txt','human\n');f.git('add','.');f.git('commit','-qm','human');
    await f.bad('receive');const first=(await status(f)).items[0]!;
    await rm(original);await f.put('other.txt','latest\n');f.git('add','.');f.git('commit','-qm','newer source');
    const output=await resolve(f,String(first.number),async()=>{});
    assert.equal(output.status,0,output.stderr);
    const archive=output.stdout.match(/^Upload current source ZIP: (.+)$/m)?.[1]?.trim();assert.ok(archive);
    const members=decodeArchive(await readFile(archive)),get=(path:string)=>new TextDecoder().decode(members.find(m=>m.path===path)?.bytes);
    assert.equal(get('other.txt'),'latest\n');assert.match(get('.laoban/handover/change.patch'),/original/);
    assert.match(get('.laoban/handover/FOR_AI.md'),/increment attempt to 2/);
    assert.deepEqual(JSON.parse(get('.laoban/handover/task.json')),{version:1,project:'@test/project',thread:{id:'review',title:'Review'}});
    const repeat=await resolve(f,String(first.number),async()=>{});
    assert.equal(repeat.status,0,repeat.stderr);
    assert.equal(repeat.stdout.match(/^Upload current source ZIP: (.+)$/m)?.[1]?.trim(),archive);
    const replacement=await f.make('rebased.zip',{change:{id:'first',attempt:2}});
    const ready=(await status(f)).items[0]!;assert.equal(ready.number,first.number);assert.equal(ready.resolution,undefined);
    await f.ok('receive','--file',replacement);
    const view=await status(f);assert.equal(view.items.length,0);assert.equal(view.recent[0]?.number,first.number);
    const task=(await taskStatus(f))[0]!;
    assert.equal(task.history.length,2);assert.ok(task.history.every(r=>r.number===first.number));
});
test('check failure handover copies compact report, retains commit and does not create another archive',async t=>{
    const f=await deliveryFixture(runCli,t,{fail:true});await f.make('red.zip');await f.bad('receive');
    const row=(await status(f)).items[0]!,revision=f.sha(),before=(await readdir(f.root)).filter(n=>n.endsWith('.zip')).length;
    let clipboard='';const r=await resolve(f,String(row.number),async text=>{clipboard=text;});
    assert.equal(r.status,0,r.stderr);assert.match(clipboard,/fix forward with a new change ID/);assert.match(clipboard,/Failure report:/);
    assert.match(clipboard,new RegExp(revision));assert.equal((await readdir(f.root)).filter(n=>n.endsWith('.zip')).length,before);
    assert.equal(f.sha(),revision);assert.equal((await status(f)).items[0]?.resolution?.copied,true);
    assert.ok(row.archive);await rm(row.archive);
    const renewed=await resolve(f,String(row.number),async()=>{});
    assert.equal(renewed.status,0,renewed.stderr);assert.match(renewed.stdout,/Current source ZIP \(if needed\):/);
    assert.equal((await readdir(f.root)).filter(n=>n.endsWith('.zip')).length,before);
    await f.put('source.txt','fixed\n');f.git('add','.');f.git('commit','-qm','fixed');
    const verified=await runCli(f.root,['check','--all']);assert.equal(verified.status,0,verified.stderr);
    assert.equal((await status(f)).items.length,0);assert.equal((await taskStatus(f,'review'))[0]?.resolutions.length,2);
});
test('numbers survive midnight, subsequent attempts and input order using only session records',()=>{
    const manifest=(id:string,attempt=1)=>({version:1,project:'@test/project',baseRevision:null,baseSnapshot:'base.zip',thread:{id:'review',title:'Review'},change:{id,attempt}});
    const rec=(session:string,id:string,attempt=1,patchNumber?:number):DeliveryHistoryRecord=>({
        session,started:session.slice(0,10)+'T00:00:00Z',completed:session.slice(0,10)+'T00:01:00Z',succeeded:false,commandsSucceeded:false,evidenceSucceeded:true,
        invocation:{},completionMetadata:{delivery:{filename:id+'.zip',manifest:manifest(id,attempt),patchCheck:false,patchNumber}}});
    const a=rec('2026-12-26-064-patch-receive','one'),b=rec('2026-12-27-064-patch-receive','two'),c=rec('2026-12-27-065-patch-receive','one',2,64);
    const original=taskPatches([a],parseManifest,'@test/project');assert.equal(original[0]?.number,64);
    const rows=taskPatches([c,b,a],parseManifest,'@test/project');
    assert.equal(rows.find(r=>r.session===a.session)?.number,64);assert.equal(rows.find(r=>r.session===c.session)?.number,64);
    assert.notEqual(rows.find(r=>r.session===b.session)?.number,64);
    assert.deepEqual(taskPatches([a,b,c],parseManifest,'@test/project'),rows);
});
