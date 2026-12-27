import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm,realpath} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {nativeScriptExecutor} from '../src/worker-dispatch';
import {nativeWorkerServices} from '../src/worker-command';
import {runCli} from '../test-support/cli-fixture';
import type {InheritedSession} from '@laoban/session';

test('release scripts and nested validation stay in the release checkout without changing ordinary dispatch',async t=>{
    const root=await mkdtemp(join(tmpdir(),'laoban-release-dispatch-'));
    t.after(()=>rm(root,{recursive:true,force:true}));
    const marker=join(root,'.laoban');
    await mkdir(marker);
    const names=['publish','releasePreflight','preparePublish','commitRelease','publishPackages','tagRelease','cleanupRelease'];
    await writeFile(join(marker,'laoban.yaml'),JSON.stringify({name:'fixture',scripts:Object.fromEntries([...names,'check','verifyPublish'].map(name=>[name,{description:name,script:'global:echo fixture'}]))}));
    await writeFile(join(marker,'config.yaml'),JSON.stringify({workers:{dispatch:true}}));
    const local:string[]=[];
    const scriptExecutor=nativeScriptExecutor({...nativeWorkerServices,defaultWorkers:1,workerCommunicationDirectory:()=>{throw Error('unexpected worker dispatch');}},
        async(_context,_services,request)=>{local.push('name' in request?request.name:'run');});
    for(const name of names){
        const result=await runCli(root,[name],{scriptExecutor});
        assert.equal(result.status,0,result.stderr);
        const forced=await runCli(root,[name,'--worker'],{scriptExecutor});
        assert.equal(forced.status,1);
        assert.match(forced.stderr,/requires the local release checkout/);
    }
    const inherited:InheritedSession={root:await realpath(root),session:'fixture-session',rootCommand:'publish',parentInstance:'fixture-parent'};
    const nested=await runCli(root,['check'],{scriptExecutor,inheritedSession:()=>inherited});
    assert.equal(nested.status,0,nested.stderr);
    const forcedNested=await runCli(root,['check','--worker'],{scriptExecutor,inheritedSession:()=>inherited});
    assert.equal(forcedNested.status,1);
    assert.match(forcedNested.stderr,/Publication validation requires the local release checkout/);
    assert.deepEqual(local,[...names,'check']);
    // Neither a read-only verification nor an unrelated inherited session is
    // subject to this special release checkout rule.
    const verify=await runCli(root,['verifyPublish','--worker'],{scriptExecutor});
    assert.equal(verify.status,1);
    assert.match(verify.stderr,/clean committed Git source/);
    const unrelated=await runCli(root,['check','--worker'],{scriptExecutor,inheritedSession:()=>({...inherited,root:join(root,'elsewhere')})});
    assert.equal(unrelated.status,1);
    assert.match(unrelated.stderr,/clean committed Git source/);
});
