import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdir,mkdtemp,writeFile,rm,readFile} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import type {TestContext} from 'node:test';
import type {GitSnapshot} from '@laoban/module-discovery';
import {assetNames,guiLocation,prepareGuiAssets} from '../src/assets';
import type {GuiLocation} from '../src/assets';

const revision=(sha:string,dirty=false):GitSnapshot=>({kind:'repository',commitSha:sha,commitMessage:'test',dirty,changedFiles:dirty?['new.ts']:[]});
const first='a'.repeat(40),second='b'.repeat(40);
async function fixture(t:TestContext){
    const root=await mkdtemp(join(tmpdir(),'laoban GUI cache '));
    t.after(()=>rm(root,{recursive:true,force:true}));
    const source=join(root,'modules','gui'),cache=join(root,'.laoban','cache','gui');
    await mkdir(join(source,'src'),{recursive:true});
    await writeFile(join(source,'module.laoban.yaml'),'name: test');
    const location:GuiLocation={kind:'workspace',source,cache};
    let git=revision(first),calls=0;
    const build=async(_source:string,output:string)=>{
        calls++;
        await mkdir(output,{recursive:true});
        await Promise.all(assetNames.map(file=>writeFile(join(output,file),'build '+calls)));
    };
    const prepare=(builder=build)=>prepareGuiAssets(location,async()=>git,builder,()=>{});
    return {root,source,cache,location,prepare,build,calls:()=>calls,set:(snapshot:GitSnapshot)=>{git=snapshot;}};
}

test('clean cache uses full source commit, serves the same entry after rollback and rebuilds missing entries',async t=>{
    const f=await fixture(t);
    assert.deepEqual(guiLocation(join(f.source,'src')),f.location);
    assert.deepEqual(guiLocation(join(f.source,'dist')),f.location);
    const a=await f.prepare();
    assert.equal(a.directory,join(f.cache,first));
    assert.equal((await f.prepare()).directory,a.directory);
    f.set(revision(second));
    assert.equal((await f.prepare()).directory,join(f.cache,second));
    f.set(revision(first));
    assert.equal((await f.prepare()).directory,a.directory);
    assert.equal(f.calls(),2);
    await rm(a.directory,{recursive:true});
    assert.equal((await f.prepare()).directory,a.directory);
    assert.equal(f.calls(),3);
});

test('dirty or unknown source uses independent disposable builds without touching clean assets',async t=>{
    const f=await fixture(t);
    const clean=await f.prepare();
    for(const snapshot of [revision(first,true),{kind:'unavailable',reason:'no Git'} as const]){
        f.set(snapshot);
        const a=await f.prepare(),b=await f.prepare();
        assert.notEqual(a.directory,b.directory);
        assert.notEqual(a.directory,clean.directory);
        await a.release();
        assert.equal(existsSync(a.directory),false);
        assert.equal(existsSync(b.directory),true);
        await b.release();
    }
    assert.equal(await readFile(join(clean.directory,'app.js'),'utf8'),'build 1');
    assert.equal(f.calls(),5);
});

test('failure, incomplete builds and revision movement cannot publish incorrect cache entries',async t=>{
    const f=await fixture(t);
    await assert.rejects(f.prepare(async(s,o)=>{await f.build(s,o);throw Error('failed');}),/failed/);
    await assert.rejects(f.prepare(async()=>{}),/required assets/);
    const lease=await f.prepare(async(s,o)=>{await f.build(s,o);f.set(revision(second));});
    assert.equal(existsSync(join(f.cache,first)),false);
    assert.equal(existsSync(join(f.cache,second)),false);
    await lease.release();
    f.set(revision(first));
    assert.equal((await f.prepare()).directory,join(f.cache,first));
});

test('installed layout never observes Git or builds and missing assets fail closed',async t=>{
    const f=await fixture(t);
    const installed=join(f.root,'node_modules','@laoban','gui');
    const directory=join(installed,'gui');
    await f.build('',directory);
    const location=guiLocation(installed);
    assert.deepEqual(location,{kind:'packaged',directory});
    const forbidden=async()=>{throw Error('must not run');};
    const lease=await prepareGuiAssets(location,forbidden,forbidden,()=>{});
    assert.equal(lease.directory,directory);
    await lease.release();
    await rm(join(directory,'app.css'));
    await assert.rejects(prepareGuiAssets(location,forbidden,forbidden,()=>{}),/missing or incomplete/);
});
