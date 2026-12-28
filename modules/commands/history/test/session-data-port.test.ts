import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {value} from '@laoban/errors';
import type {SessionDataAccess,SessionHistoryRecord} from '@laoban/session';
import type {HistoryCommandServices} from '../src';

interface CliResult {code:number;stdout:string;stderr:string}
type Run=(root:string,args:readonly string[],overrides?:Partial<HistoryCommandServices>)=>Promise<CliResult>;
const {runHistory,runLog}=require('../test-support/history-fixture.mjs') as {runHistory:Run;runLog:Run};
test('session listing and log selection both use injected semantic evidence, not session document discovery',async t=>{
    const root=await mkdtemp(join(tmpdir(),'laoban-session-port-'));
    t.after(()=>rm(root,{recursive:true,force:true}));
    const session='2026-12-27-001-check';
    const directory=join(root,'.laoban','sessions',session);
    await mkdir(directory,{recursive:true});
    await writeFile(join(directory,'laoban-failure-'+session+'.md'),'recorded failure');
    // The actual source has no structured history for this session.
    const row:SessionHistoryRecord={session,started:'2026-12-27T12:00:00Z',completed:'2026-12-27T12:01:00Z',succeeded:false,
        commandsSucceeded:false,evidenceSucceeded:true,invocation:{request:{name:'check'}}};
    let calls=0;
    const unexpected=async()=>{throw Error('Unexpected optional session evidence read');};
    const sessionData:SessionDataAccess={history:async()=>{calls++;return value([row]);},invocation:unexpected,
        activity:unexpected,invocationIds:unexpected,invocationMetadata:unexpected,result:unexpected,plan:unexpected};
    const listing=await runHistory(root,['sessions','--json'],{sessionData});
    assert.equal(listing.code,0,listing.stderr);assert.match(listing.stdout,/"status":"failed"/);
    const log=await runLog(root,['--failure'],{sessionData});
    assert.equal(log.code,0,log.stderr);assert.match(log.stdout,/recorded failure/);
    assert.equal(calls,2);
});
