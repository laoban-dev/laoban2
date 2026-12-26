import {test} from 'node:test';
import type {TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtemp,mkdir,rm,writeFile,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {workerGitHead,planLocalWorkerBundle,initialiseWorkerRepository,checkoutWorkerRepository} from '../src/index';

const git=(root:string,...args:string[])=>execFileSync('git',['-C',root,...args],{encoding:'utf8',windowsHide:true}).trim();
async function fixture(t:TestContext){
    const root=await mkdtemp(join(tmpdir(),'laoban git bundle '));
    t.after(()=>rm(root,{recursive:true,force:true}));
    const developer=join(root,'developer'),worker=join(root,'worker');
    await mkdir(developer);await mkdir(worker);
    git(developer,'init','-q');git(developer,'config','user.name','Developer');git(developer,'config','user.email','developer@example.invalid');
    git(developer,'config','commit.gpgsign','false');git(developer,'config','core.autocrlf','false');
    // An invalid remote makes accidental remote use fail.
    git(developer,'remote','add','origin','https://invalid.invalid/not-used');
    async function commit(contents:string){
        await writeFile(join(developer,'source.txt'),contents);
        git(developer,'add','source.txt');git(developer,'commit','-m',contents);
        return workerGitHead(developer);
    }
    async function transfer(sha:string,base?:string){
        const plan=await planLocalWorkerBundle(developer,sha,base);
        const bundle=join(root,sha+'.bundle');
        if(plan.mode!=='none')await plan.writeBundle(bundle);
        await checkoutWorkerRepository(worker,sha,plan.mode==='none'?undefined:bundle);
        assert.equal(await workerGitHead(worker),sha);
        assert.equal(git(developer,'for-each-ref','refs/laoban/bundles'),'');
        assert.equal(git(worker,'remote'),'');
        return plan.mode;
    }
    return {root,developer,worker,commit,transfer};
}
test('full, incremental, identical, divergent and backward sync use only committed local objects',async t=>{
    const {developer,worker,commit,transfer}=await fixture(t);
    const first=await commit('first');
    await initialiseWorkerRepository(worker,first);
    await writeFile(join(developer,'source.txt'),'uncommitted');
    await writeFile(join(developer,'private.txt'),'untracked');
    const before=git(developer,'status','--porcelain');
    assert.equal(await transfer(first),'full');
    assert.equal(await readFile(join(worker,'source.txt'),'utf8'),'first');
    await assert.rejects(readFile(join(worker,'private.txt')));
    assert.equal(git(developer,'status','--porcelain'),before);
    assert.equal(await transfer(first,first),'none');
    const second=await commit('second');
    assert.equal(await transfer(second,first),'incremental');
    git(developer,'checkout','--detach',first);
    const divergent=await commit('divergent');
    assert.equal(await transfer(divergent,second),'incremental');
    assert.equal(await readFile(join(worker,'source.txt'),'utf8'),'divergent');
    assert.equal(await transfer(first,divergent),'none');
    assert.equal(await transfer(second,'f'.repeat(40)),'full');
    assert.equal(await workerGitHead(developer),divergent);
});
test('pinned revision remains exact even when developer HEAD changes; missing prerequisites or wrong tip fail',async t=>{
    const {root,developer,worker,commit}=await fixture(t);
    const first=await commit('first');
    const second=await commit('second');
    const plan=await planLocalWorkerBundle(developer,second,first);
    assert.equal(plan.mode,'incremental');
    const bundle=join(root,'delta.bundle');
    git(developer,'checkout','--detach',first);
    await plan.writeBundle(bundle);
    await initialiseWorkerRepository(worker,second);
    await assert.rejects(checkoutWorkerRepository(worker,first,bundle),/requested commit/);
    await assert.rejects(checkoutWorkerRepository(worker,second,bundle),/prerequisite|lacks|missing/i);
    await assert.rejects(checkoutWorkerRepository(worker,second),/missing requested commit/);
    assert.equal(git(developer,'for-each-ref','refs/laoban/bundles'),'');
    assert.equal(await workerGitHead(developer),first);
    await assert.rejects(planLocalWorkerBundle(developer,'HEAD'),/exact Git commit/);
});
