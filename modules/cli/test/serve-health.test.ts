import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdir,mkdtemp,writeFile,rm,readdir} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {execFileSync} from 'node:child_process';
import type {WorkbenchRequest} from '@laoban/gui';
import {runCli} from '../test-support/cli-fixture';

test('dashboard health shares recorded CLI quality and release evidence, refreshes and does not measure or write',async t=>{
    const root=await mkdtemp(join(tmpdir(),'laoban-health-'));
    t.after(()=>rm(root,{recursive:true,force:true,maxRetries:3,retryDelay:100}));
    const git=(...args:string[])=>execFileSync('git',['-C',root,...args],{encoding:'utf8'}).trim();
    const put=(path:string,text:string)=>writeFile(join(root,path),text);
    await mkdir(join(root,'.laoban'));
    await put('.laoban/laoban.yaml','name: demo\n');
    await put('.gitignore','.laoban/status/\n.laoban/sessions/\n.laoban/state/\n');
    git('init','-q','-b','main');git('config','user.name','Test');git('config','user.email','test@example.invalid');git('config','commit.gpgSign','false');
    git('add','.');git('commit','-qm','Initial');git('tag','v1.0.0');git('commit','--allow-empty','-qm','Unreleased');
    const revision=git('rev-parse','HEAD');
    const session='2027-01-01-001-check',time='2027-01-01T00:00:00Z';
    const snapshot={kind:'repository',commitSha:revision,dirty:false,commitMessage:'Unreleased',changedFiles:[]};
    const marker='.laoban/sessions/'+session;
    await mkdir(join(root,marker),{recursive:true});await mkdir(join(root,'.laoban/status'));
    await put(marker+'/session.json',JSON.stringify({schema:1,session,started:time,invocation:{metadata:{git:snapshot}}}));
    await put(marker+'/result.json',JSON.stringify({schema:1,session,completed:time,succeeded:true,commandsSucceeded:true,evidenceSucceeded:true,completionMetadata:{git:snapshot}}));
    const record={schemaVersion:1,session,instance:'report',invocation:'check',script:'qualityCheck',step:1,directory:'.',
        attribution:{project:'demo',module:null,component:null},finishedAt:time,succeeded:true,exitCode:0,errors:[],warnings:[],metrics:{'complexity.if-statements.production:core':1}};
    const statusFile='.laoban/status/quality.jsonl';
    await put(statusFile,JSON.stringify(record)+'\n');
    let request:WorkbenchRequest|undefined;
    const started=await runCli(root,['serve','--no-open'],{serveWorkbench:async r=>{request=r;}});
    assert.equal(started.status,0,started.stderr);assert.ok(request);
    const before=await readdir(join(root,'.laoban'),{recursive:true}),refs=git('show-ref','--head'),status=git('status','--porcelain');
    const cli=async(...args:string[])=>{const result=await runCli(root,args);assert.equal(result.status,0,result.stderr);return JSON.parse(result.stdout);};
    const expectedQuality=(await cli('admin','metrics','--compare','--json')).current;
    const expectedRelease=await cli('release','changes','--json');
    const health=await request.health();
    const releaseView=(await request.releases.changes()).comparison;
    assert.deepEqual(releaseView,expectedRelease);
    assert.deepEqual(health.quality,{kind:'recorded',session:expectedQuality.session,finishedAt:expectedQuality.finishedAt,
        succeeded:expectedQuality.succeeded,verifiedRevision:expectedQuality.verifiedRevision});
    assert.deepEqual(health.release,{kind:'recorded',head:expectedRelease.head,complete:expectedRelease.complete,dirty:expectedRelease.dirty,
        baseline:expectedRelease.baseline.tag,alternatives:[],commits:expectedRelease.commits.length});
    assert.equal(git('show-ref','--head'),refs);assert.equal(git('status','--porcelain'),status);
    assert.deepEqual(await readdir(join(root,'.laoban'),{recursive:true}),before);
    await put(statusFile,JSON.stringify(record)+'\n'+JSON.stringify({...record,instance:'duplicate'})+'\n');
    git('tag','v1.1.0');
    const refreshed=await request.health();
    assert.equal(refreshed.quality.kind,'unavailable');
    assert.equal(refreshed.release.kind,'recorded');
    if(refreshed.release.kind==='recorded'){assert.equal(refreshed.release.baseline,'v1.1.0');assert.equal(refreshed.release.commits,0);}
    await rm(join(root,'.git'),{recursive:true,force:true});
    assert.equal((await request.health()).release.kind,'unavailable');
});
