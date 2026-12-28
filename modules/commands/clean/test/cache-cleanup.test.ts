import {test} from 'node:test';
import type {TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,rm,lstat,symlink} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,dirname} from 'node:path';
import {nativePathOperations,inspectLocalPath,readLocalDirectoryEntries,readLocalBinaryFile} from '@laoban/filesystem-local';
import {filesystemSessionData} from '@laoban/session';
import type {CleanCommandServices} from '../src';

interface CliResult {code:number;stdout:string;stderr:string}
const {runCli}=require('../test-support/cli-fixture.mjs') as {runCli:(root:string,args:readonly string[],overrides?:Partial<CleanCommandServices>)=>Promise<CliResult>};
async function fixture(t:TestContext){
    const root=await mkdtemp(join(tmpdir(),'laoban-cache-clean-'));
    t.after(()=>rm(root,{recursive:true,force:true}));
    const at=(path:string)=>join(root,path);
    const write=async(path:string,text:string)=>{await mkdir(dirname(at(path)),{recursive:true});await writeFile(at(path),text);};
    await mkdir(at('.laoban'));
    const run=(args:readonly string[],overrides?:Partial<CleanCommandServices>)=>runCli(root,['clean',...args],overrides);
    return {root,at,write,run};
}
const ok=(r:CliResult)=>assert.equal(r.code,0,r.stderr);
const base=filesystemSessionData({paths:nativePathOperations,inspect:inspectLocalPath,list:readLocalDirectoryEntries,readBytes:readLocalBinaryFile});
test('retained clean always removes a corrupt or populated cache and only the existing retention policy removes sessions',async t=>{
    const f=await fixture(t);
    const old='.laoban/sessions/2026-12-25-001-check/result.json',recent='.laoban/sessions/2026-12-27-001-check/result.json';
    await f.write(old,'old');await f.write(recent,'recent');
    await f.write('.laoban/cache/session-history.json','{bad');
    await f.write('.laoban/cache/nested/unknown','data');
    await f.write('child/.laoban/cache/keep','child');
    await f.write('.laoban/config.yaml','keep');
    let reads=0;
    const sessionData={...base,history:async(root:string)=>{reads++;return base.history(root);}};
    const preview=await f.run(['--last','1','--dry-run'],{sessionData});ok(preview);
    assert.match(preview.stdout,/\.laoban\/cache\/session-history.json/);
    assert.match(preview.stdout,/\.laoban\/cache\/nested\/unknown/);
    assert.equal(await readFile(f.at('.laoban/cache/session-history.json'),'utf8'),'{bad');
    assert.equal(await readFile(f.at(old),'utf8'),'old');
    ok(await f.run(['--last','1'],{sessionData}));assert.equal(reads,2);
    await assert.rejects(lstat(f.at('.laoban/cache')),{code:'ENOENT'});
    await assert.rejects(lstat(f.at(old)),{code:'ENOENT'});
    assert.equal(await readFile(f.at(recent),'utf8'),'recent');
    assert.equal(await readFile(f.at('child/.laoban/cache/keep'),'utf8'),'child');
    assert.equal(await readFile(f.at('.laoban/config.yaml'),'utf8'),'keep');
    ok(await f.run(['--last','1']));
});
test('full clean removes cache even without any session history and does not create a cache on later invocations',async t=>{
    const f=await fixture(t);
    await f.write('.laoban/cache/cache.json','garbage');
    const sessionData={...base,history:async()=>{throw Error('full cleanup must not load history');}};
    const preview=await f.run(['--full','--dry-run'],{sessionData});ok(preview);
    assert.match(preview.stdout,/\.laoban\/cache\/cache.json/);
    ok(await f.run(['--full'],{sessionData}));
    await assert.rejects(lstat(f.at('.laoban/cache')),{code:'ENOENT'});
    ok(await f.run(['--full'],{sessionData}));
    await assert.rejects(lstat(f.at('.laoban/cache')),{code:'ENOENT'});
});
test('cleanup refuses a redirected cache root and unlinks nested links without reading their target',async t=>{
    const f=await fixture(t);
    await f.write('outside/keep','keep');
    await symlink(f.at('outside'),f.at('.laoban/cache'),'junction');
    for(const args of [[],['--full'],['--dry-run']]){
        const r=await f.run(args);assert.notEqual(r.code,0);assert.match(r.stderr,/non-directory operational history/);
        assert.equal(await readFile(f.at('outside/keep'),'utf8'),'keep');
    }
    await rm(f.at('.laoban/cache'));await mkdir(f.at('.laoban/cache'));
    await symlink(f.at('outside'),f.at('.laoban/cache/link'),'junction');
    ok(await f.run([]));
    await assert.rejects(lstat(f.at('.laoban/cache')),{code:'ENOENT'});
    assert.equal(await readFile(f.at('outside/keep'),'utf8'),'keep');
});

test('both cleanup modes preserve durable local state and never list it in dry runs',async t=>{
    const f=await fixture(t);
    const names=['threads.json','patch-ids.json','delivery.json','checks/revision.json'];
    for(const name of names)await f.write('.laoban/state/'+name,name);
    for(const mode of [[],['--full']]){
        await f.write('.laoban/cache/history.json','disposable');
        const preview=await f.run([...mode,'--dry-run']);ok(preview);
        assert.doesNotMatch(preview.stdout,/\.laoban\/state/);
        ok(await f.run(mode));
        for(const name of names)assert.equal(await readFile(f.at('.laoban/state/'+name),'utf8'),name);
        await assert.rejects(lstat(f.at('.laoban/cache')),{code:'ENOENT'});
    }
});
