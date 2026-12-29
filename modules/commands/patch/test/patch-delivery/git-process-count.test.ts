import {test} from 'node:test';
import assert from 'node:assert/strict';
import {profileGitProcesses,nativeDeliveryAccess,gitProjectRoot} from '@laoban/node-git';
import {fixture,runCli} from '../../test-support/typed-fixture';

test('ordinary receive resolves Git metadata location once and avoids a second committed-tree lookup',async t=>{
    const f=await fixture(t);
    const file=await f.make(),baseline=f.sha();
    const adapter=nativeDeliveryAccess(gitProjectRoot),treeReads:string[]=[];
    const previous=process.env.GIT_TRACE2_EVENT;
    await profileGitProcesses(async env=>{
        process.env.GIT_TRACE2_EVENT=env.GIT_TRACE2_EVENT;
        try{
            const result=await runCli(f.root,['patch','receive','--file',file,'--defer-check'],{patchAccess:{...adapter,commitTree:async(root,revision)=>{
                treeReads.push(revision);return adapter.commitTree(root,revision);
            }}});
            assert.equal(result.status,0,result.stderr+'\n'+result.stdout);
            assert.match(result.stdout,/Verification deferred.*committed revision retained/);
        }finally{
            if(previous===undefined)delete process.env.GIT_TRACE2_EVENT;else process.env.GIT_TRACE2_EVENT=previous;
        }
    },profile=>{
        t.diagnostic("Incomplete Git traces: "+profile.incomplete);
        const count=profile.samples['git.rev-parse']?.length??0;
        t.diagnostic('Receive rev-parse calls: '+count);
        t.diagnostic("Receive total completed Git traces: "+Object.values(profile.samples).reduce((sum,samples)=>sum+samples.length,0));
        assert.ok(count>0&&count<=12,'unexpected repeated rev-parse calls: '+count);
    });
    assert.deepEqual(treeReads,[baseline],'only the baseline tree needs a separate lookup');
    assert.equal(f.git('status','--porcelain'),'');
    assert.match(f.git('log','-1','--format=%B'),/Change-Id: first/);
});
