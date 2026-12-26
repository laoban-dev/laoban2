import {test} from 'node:test';
import assert from 'node:assert/strict';
import type {TestContext} from 'node:test';
import {rm,readFile,readdir,utimes} from 'node:fs/promises';
import {join} from 'node:path';
import {decodeArchive} from '@laoban/zip-io';
import {taskPatches,resolutionLinks} from '../src/task-activity';
import type {TaskPatch,ResolutionLink} from '../src/task-activity';
import {attentionActions} from '../src/attention-actions';
import type {AttentionAction,AttentionStage} from '../src/attention-actions';
import type {AttentionItem} from '../src';
import {parseManifest,commitMessage} from '../src';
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

interface Link {target:{number:number;session:string;key:string};response:{number?:number;filename:string};state:string}
const linkedStatus=async(f:Fixture)=>JSON.parse(await f.ok('status','--json')) as {items:Item[];links:Link[];actions:Record<AttentionStage,AttentionAction[]>};
const reference=(row:Item,key='review/first')=>({number:row.number,session:row.session,key});
test('resolution request, incoming correction, failed correction and verified fix forward retain exact links',async t=>{
    const f=await deliveryFixture(runCli,t,{fail:true});
    await f.make('red.zip');await f.bad('receive');
    const original=(await linkedStatus(f)).items[0]!,ref=reference(original);
    let clipboard='';const requested=await resolve(f,String(original.number),async text=>{clipboard=text;});
    assert.equal(requested.status,0,requested.stderr);
    assert.ok(clipboard.includes('resolves:\n  - number: '+ref.number+'\n    session: '+ref.session+'\n    key: '+ref.key));
    const before=await linkedStatus(f);
    assert.equal(before.links.length,0);
    assert.equal(before.actions.resolutionRequested[0]?.number,ref.number);
    assert.equal(before.actions.resolutionRequested[0]?.nextAction,'Return to conversation');
    assert.equal(before.actions.needsResolution.length,0);
    const correction=await f.make('correction.zip',{change:{id:'repair',attempt:1},resolves:[ref]},'other.txt');
    let view=await linkedStatus(f);
    assert.equal(view.links[0]?.state,'received — new');assert.equal(view.links[0]?.target.number,ref.number);
    assert.ok(view.items.some(i=>i.session===ref.session));
    assert.equal(view.actions.resolutionReceived[0]?.filename,'correction.zip');
    assert.deepEqual(view.actions.resolutionReceived[0]?.resolves,[ref.number]);
    assert.equal(view.actions.incoming.length+view.actions.needsResolution.length+view.actions.resolutionRequested.length,0);
    const compact=await f.ok('status');
    assert.match(compact,/Resolution received/);
    assert.equal(compact.split('correction.zip').length-1,1);
    assert.doesNotMatch(compact,/Resolution deliveries|red\.zip/);
    assert.match(await f.ok('status','--full'),/Resolution deliveries/);
    await f.bad('receive','--file',correction);
    view=await linkedStatus(f);
    assert.equal(view.links[0]?.state,'received — check failed');
    const failed=view.items.find(i=>i.filename==='correction.zip')!;
    assert.ok(failed.number);assert.notEqual(failed.number,ref.number);
    assert.ok(view.items.some(i=>i.session===ref.session));
    assert.deepEqual(view.actions.needsResolution.map(i=>i.number),[failed.number]);
    assert.equal(view.actions.needsResolution[0]?.nextAction,'task resolve '+failed.number);
    assert.equal(view.actions.resolutionRequested.length,0);
    await f.make('fixed.zip',{change:{id:'finish-repair',attempt:1},resolves:[ref,reference(failed,'review/repair')]},'source.txt','fixed\n');
    const ready=await linkedStatus(f);
    assert.equal(ready.actions.resolutionReceived.length,1);
    assert.deepEqual(ready.actions.resolutionReceived[0]?.resolves.sort((a,b)=>a-b),[ref.number,failed.number].sort((a,b)=>a-b));
    assert.equal(ready.actions.needsResolution.length,0);
    await f.ok('receive');
    view=await linkedStatus(f);
    assert.equal(view.items.length,0);
    assert.equal(view.links.filter(l=>l.state==='verified').length,2);
    assert.ok(view.links.some(l=>l.state==='received — check failed'));
    assert.match(f.git('log','-1','--format=%B'),new RegExp('Resolves: '+ref.number+' '+ref.session+' review/first'));
    const task=await runCli(f.root,['task','status','review','--json']);
    const data=JSON.parse(task.stdout) as {tasks:{links:Link[]}[]};
    assert.equal(data.tasks[0]?.links.filter(l=>l.state==='verified').length,2);
    assert.match(await f.ok('status','--full'),/Resolution deliveries/);
    assert.match(await f.ok('status','--all'),/RESOLVES/);
});
test('a rebased attempt can resolve its own earlier failed session; unknown or incorrect references cannot close another failure',async t=>{
    const f=await deliveryFixture(runCli,t);
    await f.make('conflicted.zip');await f.put('source.txt','human\n');f.git('add','.');f.git('commit','-qm','human');
    await f.bad('receive');const original=(await linkedStatus(f)).items[0]!,ref=reference(original);
    const r=await resolve(f,String(ref.number),async()=>{});assert.equal(r.status,0,r.stderr);
    const wrong=await f.make('wrong-ref.zip',{change:{id:'wrong',attempt:1},resolves:[{...ref,number:ref.number+1}]},'other.txt');
    await f.ok('receive','--file',wrong);
    let view=await linkedStatus(f);
    assert.ok(view.items.some(i=>i.session===ref.session));
    assert.equal(view.links[0]?.state,'unmatched reference');
    assert.equal(view.actions.resolutionRequested[0]?.number,ref.number);
    const rebased=await f.make('rebased.zip',{change:{id:'first',attempt:2},resolves:[ref]});
    view=await linkedStatus(f);
    assert.ok(view.links.some(l=>l.state==='received — new'));
    assert.equal(view.actions.resolutionReceived[0]?.number,ref.number);
    await f.ok('receive','--file',rebased);view=await linkedStatus(f);
    assert.equal(view.items.length,0);
    const verified=view.links.find(l=>l.state==='verified');
    assert.equal(verified?.response.number,ref.number);
    assert.equal(verified?.target.session,ref.session);
});
test('verified cross-change response closes a rebase failure only after successful check',async t=>{
    const f=await deliveryFixture(runCli,t,{fail:true});
    await f.make('conflicted.zip');await f.put('source.txt','human\n');f.git('add','.');f.git('commit','-qm','human');
    await f.bad('receive');const ref=reference((await linkedStatus(f)).items[0]!);
    const correction=await f.make('correction.zip',{change:{id:'new-fix',attempt:1},resolves:[ref]},'source.txt','fixed\n');
    assert.ok((await linkedStatus(f)).items.some(i=>i.session===ref.session));
    await f.ok('receive','--file',correction);const view=await linkedStatus(f);
    assert.equal(view.items.length,0);assert.equal(view.links[0]?.state,'verified');
});

test('resolution references identify exact failure sessions and are reserved commit trailers',()=>{
    const base={version:1,project:'@test/project',baseRevision:'a'.repeat(40),thread:{id:'technical-debt',title:'Technical debt'},change:{id:'fix-archive',attempt:1}};
    const r={number:64,session:'2026-12-26-064-patch-receive',key:'technical-debt/fix-archive'};
    const m=parseManifest({...base,resolves:[r]});
    assert.deepEqual(m.resolves,[r]);
    assert.match(commitMessage({manifest:m,message:'fix: correction'}),/Resolves: 64 2026-12-26-064-patch-receive technical-debt\/fix-archive\n$/);
    for(const resolves of [[64],null,[r,r],[{...r,number:0}],[{...r,session:'../bad'}],[{...r,key:'x/y\nResolves: bad'}],[{...r,unexpected:true}]])
        assert.throws(()=>parseManifest({...base,resolves}),/resolves/);
    assert.throws(()=>commitMessage({manifest:m,message:'fix: forged\n\nResolves: 64'}),/reserved/);
});

test('a stale passing response, inconclusive check or later definitive failure never verifies a resolution',async()=>{
    const target={number:64,session:'2026-12-26-064-patch-receive',key:'review/first'};
    const baseline=parseManifest({version:1,project:'@test/project',baseRevision:'a'.repeat(40),thread:{id:'review',title:'Review'},change:{id:'first',attempt:1}});
    const original:TaskPatch={...target,filename:'first.zip',manifest:baseline,state:'rebase required',started:'2026-12-26T12:00:00Z',completed:'2026-12-26T12:01:00Z'};
    const response:TaskPatch={key:'review/repair',number:65,session:'2026-12-26-065-patch-receive',manifest:{...baseline,change:{id:'repair',attempt:1},resolves:[target]},
        filename:'repair.zip',revision:'b'.repeat(40),state:'verified',started:'2026-12-26T12:02:00Z',completed:'2026-12-26T12:03:00Z'};
    const revision=response.revision!;
    const passed={revision,state:'passed' as const},failed={revision,state:'failed' as const};
    assert.equal((await resolutionLinks([response,original],[],[],[passed],async()=>false))[0]?.state,'revision not reachable');
    assert.equal((await resolutionLinks([response,original],[],[],[],async()=>true))[0]?.state,'received — verification inconclusive');
    assert.equal((await resolutionLinks([response,original],[],[],[failed,passed],async()=>true))[0]?.state,'received — check failed');
    assert.equal((await resolutionLinks([response,original],[],[],[passed],async()=>true))[0]?.state,'verified');
    assert.equal((await resolutionLinks([response],[],[],[passed],async()=>true))[0]?.state,'unmatched reference');
});


test('ignore records acceptance, not verification, and survives another invocation',async t=>{
    const f=await deliveryFixture(runCli,t,{fail:true});
    await f.make('red.zip');await f.bad('receive');
    const row=(await linkedStatus(f)).items[0]!,head=f.sha();
    assert.equal((await resolve(f,String(row.number),async()=>{})).status,0);
    assert.equal((await linkedStatus(f)).actions.resolutionRequested[0]?.number,row.number);
    const ignored=await runCli(f.root,['task','ignore',String(row.number)],{copyToClipboard:async()=>{assert.fail('ignore must not call clipboard');}});
    assert.equal(ignored.status,0,ignored.stderr);
    assert.match(ignored.stdout,/Ignored #/);
    const view=await linkedStatus(f);
    assert.equal(view.actions.needsResolution.length+view.actions.resolutionRequested.length,0);
    assert.equal(view.actions.ignored[0]?.number,row.number);
    assert.equal(view.actions.ignored[0]?.status,'check failed');
    assert.equal(f.sha(),head);
    assert.match(await f.ok('status'),/HEAD .* — FAILED/);
    assert.match(await f.ok('status'),/1 ignored/);
    assert.doesNotMatch(await f.ok('status'),/red\.zip/);
    assert.match(await f.ok('status','--full'),/Ignored[\s\S]*red\.zip/);
    const history=await runCli(f.root,['task','status','review']);
    assert.match(history.stdout,/ignored/);
    assert.match(history.stdout,/-task-ignore/);
    assert.notEqual((await resolve(f,undefined,async()=>{})).status,0);
    assert.notEqual((await runCli(f.root,['task','ignore',String(row.number)])).status,0);
});
test('ignoring a failed rebase does not ignore a new attempt with the same number',async t=>{
    const f=await deliveryFixture(runCli,t);
    await f.make('old.zip');await f.put('source.txt','human\n');f.git('add','.');f.git('commit','-qm','human');
    await f.bad('receive');
    const row=(await linkedStatus(f)).items[0]!;
    assert.equal((await runCli(f.root,['task','ignore',String(row.number)])).status,0);
    assert.equal((await linkedStatus(f)).actions.ignored.length,1);
    await f.make('second.zip',{change:{id:'first',attempt:2}});
    const ready=await linkedStatus(f);
    assert.equal(ready.actions.ignored.length,0);
    assert.equal(ready.actions.incoming[0]?.number,row.number);
    await f.put('source.txt','again\n');f.git('add','.');f.git('commit','-qm','again');
    await f.bad('receive');
    const failed=await linkedStatus(f);
    assert.equal(failed.actions.needsResolution[0]?.number,row.number);
    assert.equal(failed.actions.ignored.length,0);
});
test('action projection folds only exact current responses including running checks; unmatched references do not hide failures',()=>{
    const original:AttentionItem={filename:'old.zip',thread:'review',change:'first',attempt:1,key:'review/first',number:66,session:'s1',state:'check failed'};
    const response:AttentionItem={filename:'response.zip',thread:'review',change:'repair',attempt:1,key:'review/repair',number:67,session:'s2',state:'check running'};
    const manifest:ChangeManifest={version:1,project:'@test/project',baseRevision:null,baseSnapshot:'base.zip',thread:{id:'review',title:'Review'},change:{id:'repair',attempt:1}};
    const link:ResolutionLink={target:{number:66,session:'s1',key:'review/first'},response:{manifest,filename:response.filename,number:67,session:'s2',state:'check running'},state:'received — check running'};
    const view=attentionActions([original,response],[link]);
    assert.equal(view.inProgress.length,1);
    assert.deepEqual(view.inProgress[0]?.resolves,[66]);
    assert.equal(view.needsResolution.length,0);
    assert.equal(attentionActions([original,response],[{...link,state:'unmatched reference'}]).needsResolution.length,1);
    assert.equal(attentionActions([original,response],[{...link,response:{...link.response,session:'stale'}}]).needsResolution.length,1);
    assert.equal(attentionActions([original],[link]).needsResolution.length,1);
});
