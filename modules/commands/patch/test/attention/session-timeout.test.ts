import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdir,readFile,readdir} from 'node:fs/promises';
import {join} from 'node:path';
import {filesystemSessionData,withIncompleteSessionTimeout} from '@laoban/session';
import {value} from '@laoban/errors';
import {nativePathOperations,inspectLocalPath,readLocalDirectoryEntries,readLocalBinaryFile} from '@laoban/filesystem-local';
import {deliveryFixture,runCli} from '../../test-support/typed-fixture';

test('expired progress no longer hides a ready delivery and does not remove recorded evidence',async t=>{
    const f=await deliveryFixture(runCli,t);
    await f.make('waiting.zip');
    const session='2026-12-27-001-patch-receive',relative='.laoban/sessions/'+session,dir=join(f.root,relative);
    await mkdir(dir,{recursive:true});
    const manifest={version:1,project:'@test/project',baseRevision:f.sha(),thread:{id:'review',title:'Review'},change:{id:'first',attempt:1}};
    const progress=JSON.stringify({kind:'delivery-progress',delivery:{filename:'waiting.zip',manifest,phase:'integrating'}})+'\n';
    await f.put(relative+'/session.json',JSON.stringify({schema:1,session,started:'2026-12-27T12:00:00Z',invocation:{request:{name:'patch'}}}));
    await f.put(relative+'/events.jsonl',progress);await f.put(relative+'/.active','active\n');
    let now=new Date('2026-12-27T12:59:59Z');
    const data=filesystemSessionData({paths:nativePathOperations,inspect:inspectLocalPath,list:readLocalDirectoryEntries,readBytes:readLocalBinaryFile});
    const sessionData=withIncompleteSessionTimeout(data,async()=>value(60),{currentTime:()=>now});
    const status=async()=>{
        const result=await runCli(f.root,['patch','status','--json'],{sessionData});
        assert.equal(result.status,0,result.stderr);
        const state=JSON.parse(result.stdout) as {items:readonly {filename:string;state:string}[]};
        return state.items.filter(i=>i.filename==='waiting.zip').map(i=>i.state);
    };
    assert.deepEqual(await status(),['integrating']);
    now=new Date('2026-12-27T13:00:00Z');
    assert.deepEqual(await status(),['ready']);
    const history=await runCli(f.root,['patch','status','--all','--json'],{sessionData});
    assert.equal(history.status,0,history.stderr);
    const rows=(JSON.parse(history.stdout) as {rows:readonly {phase:string;check:boolean|null}[]}).rows;
    assert.equal(rows[0]?.phase,'timed-out');assert.equal(rows[0]?.check,null);
    assert.deepEqual((await readdir(dir)).sort(),['.active','events.jsonl','session.json']);
    assert.equal(await readFile(join(dir,'events.jsonl'),'utf8'),progress);
});
