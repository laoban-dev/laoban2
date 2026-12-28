import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,readdir,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {nativeCommandServices} from '../src/commands';
import {runLaoban} from '../src/launcher';
import {isDocumentObject} from '@laoban/config-discovery';

test('native history uses runtime timeout and injected clock, reports timed-out separately and never writes evidence',async t=>{
    const root=await mkdtemp(join(tmpdir(),'laoban-timeout-'));t.after(()=>rm(root,{recursive:true,force:true}));
    const marker=join(root,'.laoban'),sessions=join(marker,'sessions'),session='2026-12-27-001-check',dir=join(sessions,session);
    await mkdir(dir,{recursive:true});
    await writeFile(join(marker,'laoban.yaml'),'name: example\n');
    await writeFile(join(marker,'config.yaml'),'sessionHistory: {incompleteTimeoutMinutes: 15}\n');
    const metadata=JSON.stringify({schema:1,session,started:'2026-12-27T12:00:00Z',invocation:{request:{name:'check'}}});
    await writeFile(join(dir,'session.json'),metadata);await writeFile(join(dir,'.active'),'active\n');
    let now=new Date('2026-12-27T12:14:59Z');
    const run=async(...args:string[])=>{
        let stdout='',stderr='';
        const status=await runLaoban(['admin','sessions','--directory',root,'--json',...args],{
            writeOut:s=>{stdout+=s;},writeErr:s=>{stderr+=s;},writeBytes:async()=>{}
        },(out,err,bytes)=>({...nativeCommandServices(out,err,bytes,undefined,{currentTime:()=>now}),cwd:()=>root}));
        assert.equal(status,0,stderr);
        const parsed:unknown=JSON.parse(stdout);
        assert.ok(isDocumentObject(parsed)&&Array.isArray(parsed.rows));
        return parsed.rows as readonly Record<string,unknown>[];
    };
    assert.equal((await run())[0]?.status,'unknown');
    now=new Date('2026-12-27T12:15:00Z');
    const expired=(await run('--status','timed-out'))[0];
    assert.equal(expired?.status,'timed-out');assert.equal(expired?.timedOut,true);
    assert.equal(expired?.completed,null);assert.equal(expired?.succeeded,null);
    assert.deepEqual(await run('--failed'),[]);
    assert.deepEqual((await readdir(dir)).sort(),['.active','session.json']);
    assert.equal(await readFile(join(dir,'session.json'),'utf8'),metadata);
    // A real late completion is authoritative, even if the active marker remains.
    await writeFile(join(dir,'result.json'),JSON.stringify({schema:1,session,completed:'2026-12-27T12:16:00Z',succeeded:true}));
    now=new Date('2026-12-27T12:17:00Z');
    const completed=(await run())[0];assert.equal(completed?.status,'passed');assert.equal(completed?.timedOut,undefined);
    assert.deepEqual(await run('--status','timed-out'),[]);
});

test('native session snapshot persists across invocations and retained clean never creates or updates it during planning',async t=>{
    const root=await mkdtemp(join(tmpdir(),'laoban-snapshot-cli-'));t.after(()=>rm(root,{recursive:true,force:true}));
    const marker=join(root,'.laoban'),session='2026-12-27-001-check',dir=join(marker,'sessions',session),cache=join(marker,'cache','session-history.json');
    await mkdir(dir,{recursive:true});await writeFile(join(marker,'laoban.yaml'),'name: example\n');
    await writeFile(join(dir,'session.json'),JSON.stringify({schema:1,session,started:'2026-12-27T12:00:00Z',invocation:{request:{name:'check'}}}));
    await writeFile(join(dir,'result.json'),JSON.stringify({schema:1,session,completed:'2026-12-27T12:01:00Z',succeeded:true}));
    const run=async(...args:string[])=>{
        let stdout='',stderr='';
        const status=await runLaoban([...args,'--directory',root],{
            writeOut:s=>{stdout+=s;},writeErr:s=>{stderr+=s;},writeBytes:async()=>{}
        },(out,err,bytes)=>({...nativeCommandServices(out,err,bytes,undefined,{currentTime:()=>new Date('2026-12-28T12:00:00Z')}),cwd:()=>root}));
        assert.equal(status,0,stderr);return stdout;
    };
    await run('clean','--last','1','--dry-run');
    await assert.rejects(readFile(cache),{code:'ENOENT'});
    const cold=await run('admin','sessions','--json'),bytes=await readFile(cache,'utf8');
    assert.equal(JSON.parse(bytes).records.length,1);
    assert.equal(await run('admin','sessions','--json'),cold);
    await run('clean','--last','1','--dry-run');assert.equal(await readFile(cache,'utf8'),bytes);
    await run('clean','--last','1');await assert.rejects(readFile(cache),{code:'ENOENT'});
    assert.equal(await run('admin','sessions','--json'),cold);
    assert.equal(JSON.parse(await readFile(cache,'utf8')).records.length,1);
});
