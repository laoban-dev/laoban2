import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {execFileSync,execSync,spawnSync} from 'node:child_process';

const {planForWithToken}=require('../test-support/publication-fixture.mjs') as {
    planForWithToken:(name:string)=>{nodes:readonly {action:{command:string};target:{scope:string}}[]}
};

test('the actual release preflight fetches version tags without clobbering divergent thread or version tags',async t=>{
    const root=await mkdtemp(join(tmpdir(),'laoban-release-tags-'));
    t.after(()=>rm(root,{recursive:true,force:true}));
    const origin=join(root,'remote with spaces'),local=join(root,'local');
    await mkdir(origin);await mkdir(local);
    const git=(...args:string[])=>execFileSync('git',['-C',local,...args],{encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
    git('init','-q','-b','main');git('config','user.name','Tester');git('config','user.email','tester@example.invalid');git('config','commit.gpgSign','false');
    execFileSync('git',['init','-q','--bare',origin]);git('remote','add','origin',origin);
    git('commit','-qm','release','--allow-empty');
    const released=git('rev-parse','HEAD');
    git('tag','v1.0.0');git('tag','laoban/thread/gui');git('tag','laoban/thread/releases');
    git('push','origin','main','--tags');
    git('commit','-qm','next change','--allow-empty');
    const current=git('rev-parse','HEAD');
    git('tag','-f','laoban/thread/gui');git('tag','-f','laoban/thread/releases');
    assert.equal(spawnSync('git',['-C',local,'fetch','--tags','origin'],{encoding:'utf8'}).status,1,'the old fetch rejects divergent thread tags');
    git('tag','-d','v1.0.0');
    const fetches=planForWithToken('publish').nodes.filter(n=>n.action.command.startsWith('git fetch '));
    assert.equal(fetches.length,1);assert.equal(fetches[0]!.target.scope,'workspace');
    const fetch=fetches[0]!.action.command;
    execSync(fetch,{cwd:local,stdio:'pipe'});
    assert.equal(git('rev-parse','refs/tags/v1.0.0'),released);
    assert.equal(git('rev-parse','refs/tags/laoban/thread/gui'),current);
    assert.equal(git('rev-parse','refs/tags/laoban/thread/releases'),current);
    git('tag','-f','v1.0.0');
    assert.throws(()=>execSync(fetch,{cwd:local,stdio:'pipe'}),'a conflicting release tag must not be forced');
    assert.equal(git('rev-parse','refs/tags/v1.0.0'),current);
});
