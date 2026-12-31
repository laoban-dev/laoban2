import {test} from 'node:test';
import type {TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {mkdir,mkdtemp,writeFile,readFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import type {WorkbenchRequest} from '@laoban/gui';
import type {ProfileRecord,StatusRecord} from '@laoban/session';
import {localObservationStore,localSessionStore,localLogPaths} from '@laoban/node-session';
import {nativePathOperations,readLocalDirectoryEntries,inspectLocalPath,readLocalBinaryFile} from '@laoban/filesystem-local';
import {runCli} from '../test-support/cli-fixture';

const git=(sha:string)=>({kind:'repository',commitSha:sha.repeat(40),commitMessage:'Recorded '+sha,dirty:false,changedFiles:[]});
const invocation={request:{name:'check'},metadata:{command:'check',git:git('a')}};
const record=(session:string,instance:string,module:string|null):StatusRecord=>({
    schemaVersion:1,session,instance,invocation:'check',script:'compile',step:1,directory:module?'modules/a':'.',
    attribution:{project:'project',module,component:'component'},finishedAt:'2026-12-31T00:00:04.000Z',
    succeeded:module===null,exitCode:module===null?0:1,errors:module===null?[]:['compile failed'],warnings:[]
});
async function fixture(t:TestContext){
    const root=await mkdtemp(join(tmpdir(),'laoban-session-workbench-'));
    t.after(()=>rm(root,{recursive:true,force:true}));
    const marker=join(root,'.laoban'),directory=join(marker,'sessions');
    await mkdir(marker);
    await writeFile(join(marker,'laoban.yaml'),'name: project\n');
    const store=localSessionStore(directory),observations=localObservationStore(marker,{paths:nativePathOperations,
        inspect:inspectLocalPath,list:readLocalDirectoryEntries,readBytes:readLocalBinaryFile});
    const requests:WorkbenchRequest[]=[];
    const result=await runCli(root,['serve','--no-open'],{serveWorkbench:async request=>{requests.push(request);}});
    assert.equal(result.status,0,result.stderr);
    assert.ok(requests[0]);
    return {root,marker,directory,store,observations,queries:requests[0].sessions};
}
async function createSession(f:Awaited<ReturnType<typeof fixture>>,started:Date){
    const id=await f.store.allocate('check',started);
    await f.store.document(id,'session.json',{schema:1,session:id,started:started.toISOString(),invocation});
    return id;
}
const finish=(f:Awaited<ReturnType<typeof fixture>>,id:string,succeeded:boolean)=>f.store.document(id,'result.json',{
    schema:1,session:id,completed:'2026-12-31T00:00:10.000Z',succeeded,commandsSucceeded:succeeded,evidenceSucceeded:true,completionMetadata:{git:git('b')}
});

test('workbench shares CLI session filtering, saved revisions, expiry and fresh completion evidence',async t=>{
    const f=await fixture(t),completed=await createSession(f,new Date('2026-12-31T00:00:00Z'));
    await finish(f,completed,false);
    const active=await createSession(f,new Date());
    const stale=await createSession(f,new Date('2020-01-01T00:00:00Z'));
    await f.store.activate!(active);await f.store.activate!(stale);
    const list=await f.queries.list({all:true});
    assert.equal(list.rows.find(r=>r.session===active)?.activeMarker,true);
    assert.equal(list.rows.find(r=>r.session===stale)?.status,'timed-out');
    assert.equal(list.rows.find(r=>r.session===stale)?.activeMarker,false);
    const filtered=await f.queries.list({last:'1',failed:true});
    const cli=await runCli(f.root,['admin','sessions','--last','1','--failed','--json']);
    assert.equal(cli.status,0,cli.stderr);
    assert.deepEqual(filtered.rows.map(r=>r.session),JSON.parse(cli.stdout).rows.map((r:{session:string})=>r.session));
    assert.equal(filtered.rows[0]?.git?.kind==='repository'&&filtered.rows[0].git.commitSha,'a'.repeat(40));
    assert.equal(filtered.rows[0]?.gitAtEnd?.kind==='repository'&&filtered.rows[0].gitAtEnd.commitSha,'b'.repeat(40));
    await f.store.deactivate!(active);await finish(f,active,true);
    const updated=await f.queries.detail(active);
    assert.equal(updated?.row.status,'passed');
    assert.equal(updated?.row.activeMarker,false);
    assert.equal(await f.queries.detail('2026-missing'),undefined);
    assert.equal(await f.queries.detail('../secret'),undefined);
});

test('workbench shows exact observed commands and stages, child invocation, safe log tails and failure reports',async t=>{
    const f=await fixture(t),id=await createSession(f,new Date());
    await f.store.activate!(id);
    const child=await f.store.join!({session:id,rootCommand:'check',parentInstance:'root'},'compile');
    await child.document('session.json',{schema:1,session:id,invocationId:child.id,started:'2026-12-31T00:00:01.000Z',invocation:{request:{name:'compile'}}});
    await child.document('result.json',{schema:1,session:id,invocationId:child.id,completed:'2026-12-31T00:00:03.000Z',succeeded:false});
    await f.store.appendEvent(id,{kind:'started',instance:'root',time:'2026-12-31T00:00:01.000Z'});
    const first={...record(id,'producer1',null),workspaceStep:'step-a'},second={...record(id,'producer2',null),workspaceStep:'step-a'};
    const moduleLog=localLogPaths.legacyInstanceLogPath('producer1',null,'project');
    const module={...record(id,'report','module-a'),logPath:moduleLog,reportSource:{instance:'producer1',project:'project',module:null,file:'report.json'}};
    const profile=(r:StatusRecord,startedNs:number,durationNs:number):ProfileRecord=>({...r,startedNs,durationNs});
    await f.observations.appendStatus(first);
    await f.observations.appendStatus({...second,succeeded:false,exitCode:1});
    await f.observations.appendStatus(module);
    await f.observations.appendProfile(profile(first,0,2e9));
    await f.observations.appendProfile(profile(second,1e9,2e9));
    // Different recorded directory means timing must not be joined to the status.
    await f.observations.appendProfile({...module,durationNs:7e9,directory:'different'});
    await f.observations.appendStatus(record('2026-other','other','other-module'));
    const path=join(f.directory,id,...moduleLog.split('/'));
    await mkdir(join(path,'..'),{recursive:true});
    await writeFile(path,'x'.repeat(70000)+'\nlast line');
    await f.store.writeFailureReport!(id,child.id,'compile failure report');
    const detail=await f.queries.detail(id);
    assert.ok(detail);
    assert.equal(detail.invocations[0]?.row.commandLine,'compile');
    assert.equal(detail.invocations[0]?.row.status,'failed');
    assert.equal(detail.events[0]?.instance,'root');
    assert.equal(detail.stages[0]?.durationNs,'3000000000');
    assert.equal(detail.stages[0]?.succeeded,false);
    assert.equal(detail.stages[0]?.groups,2);
    assert.equal(detail.commands.find(r=>r.identity.instance==='report'&&r.succeeded===false)?.durationNs,null);
    assert.equal(detail.commands.find(r=>r.identity.instance==='report'&&r.succeeded===null)?.durationNs,7e9);
    assert.ok(detail.commands.every(r=>r.identity.session===id));
    assert.ok(detail.logs.includes(moduleLog));
    assert.equal(detail.failureReport,true);
    const log=await f.queries.log(id,moduleLog);
    assert.equal(log.kind,'text');
    if(log.kind==='text'){assert.equal(log.truncated,true);assert.equal(Buffer.byteLength(log.text),65536);assert.ok(log.text.endsWith('last line'));}
    const cli=await runCli(f.root,['admin','log',id,'--path',moduleLog]);
    assert.equal(cli.status,0,cli.stderr);assert.match(cli.stdout,/x{70000}\nlast line/);
    assert.deepEqual(await f.queries.failure(id),{kind:'text',text:'compile failure report',truncated:false});
    assert.equal((await f.queries.log(id,'../laoban.yaml')).kind,'unavailable');
    assert.equal((await f.queries.log('../secret',moduleLog)).kind,'unavailable');
    assert.equal(await readFile(path,'utf8'),'x'.repeat(70000)+'\nlast line');
});
