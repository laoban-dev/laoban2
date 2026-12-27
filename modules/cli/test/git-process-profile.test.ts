import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {runCli} from '../test-support/cli-fixture';

test('CLI records opt-in Git process profiles in ordinary session history',async t=>{
    const root=await mkdtemp(join(tmpdir(),'laoban-git-profile-cli-'));
    t.after(()=>rm(root,{recursive:true,force:true}));
    await mkdir(join(root,'.laoban'));
    await writeFile(join(root,'module.laoban.yaml'),JSON.stringify({name:'module'}));
    await writeFile(join(root,'.laoban','laoban.yaml'),JSON.stringify({name:'project',scripts:{
        probe:{description:'probe',script:{command:'global:git --version && git --version',status:true}},
        empty:{description:'empty',script:{command:'global:echo empty',status:true}},
        failure:{description:'failure',script:{command:'global:git --not-a-real-option',status:true}}
    }}));
    const history=async(script:string)=>runCli(root,['admin','profile','--operation','git','--script',script,'--json']);
    const normal=await runCli(root,['probe','--build']);
    assert.equal(normal.status,0,normal.stderr);
    const unrecorded=await history('probe');
    assert.equal(unrecorded.status,0,unrecorded.stderr);
    assert.equal(JSON.parse(unrecorded.stdout).recorded,false);
    const profiled=await runCli(root,['probe','--build','--profile','--focus','git']);
    assert.equal(profiled.status,0,profiled.stderr);
    assert.match(profiled.stdout,/git\.version\s+2\s/);
    const recorded=await history('probe');
    assert.equal(recorded.status,0,recorded.stderr);
    const summary=JSON.parse(recorded.stdout);
    assert.equal(summary.recorded,true);
    assert.equal(summary.completed,2);
    assert.equal(summary.incomplete,0);
    assert.equal(summary.operations[0].operation,'git.version');
    const detail=await runCli(root,['admin','profile','--operation','git','--session',summary.session,'--full']);
    assert.equal(detail.status,0,detail.stderr);
    assert.match(detail.stdout,/Git: 2 completed calls/);
    assert.match(detail.stdout,/INSTANCE/);
    const plain=await runCli(root,['admin','profile','--script','probe']);
    assert.equal(plain.status,0,plain.stderr);
    assert.match(plain.stdout,/DURATION|MEAN/);
    const empty=await runCli(root,['empty','--build','--profile','--focus','git']);
    assert.equal(empty.status,0,empty.stderr);
    const emptyHistory=JSON.parse((await history('empty')).stdout);
    assert.equal(emptyHistory.recorded,true);
    assert.equal(emptyHistory.completed,0);
    const failed=await runCli(root,['failure','--build','--profile','--focus','git']);
    assert.notEqual(failed.status,0);
    const failedHistory=JSON.parse((await history('failure')).stdout);
    assert.equal(failedHistory.recorded,true);
    assert.equal(failedHistory.completed,1);
});
