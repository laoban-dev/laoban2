import {test} from 'node:test';
import assert from 'node:assert/strict';
import {resolve,isAbsolute} from 'node:path';
import {errors,value,valueOrThrow} from '@laoban/errors';
import {edge,normaliseExecutionPlan,runExecutionPlan} from '@laoban/script-runner';
import type {ReadyCandidate,RunResult} from '@laoban/script-runner';
import {publicationLifecycle} from '../src/publication-lifecycle';
import {createFailureEvidence,renderPublicationNextSteps} from '../src/failure-report';

const steps=[
    ['releasePreflight',1,1,'git fetch --no-tags origin "refs/tags/v*:refs/tags/v*"'],
    ['publish',0,2,'laoban preparePublish --build'],
    ['commitRelease',3,1,'git add -A'],
    ['commitRelease',3,2,'git diff --cached --quiet || git commit -m "Release 1.2.3"'],
    ['commitRelease',3,3,'git push origin HEAD'],
    ['publish',0,4,'laoban publishPackages --build'],
    ['tagRelease',5,1,'git tag -a v1.2.3 -m "Release 1.2.3"'],
    ['tagRelease',5,2,'git push origin refs/tags/v1.2.3'],
    ['publish',0,6,'laoban cleanupRelease --build']
] as const;
const candidates:ReadyCandidate[]=steps.map(([script,call,step,command],i)=>({
    id:String(i),rootScript:'publish',path:call?[{step:call,script}]:[],step,group:i,
    target:{scope:'workspace',module:null},members:['app'],singleton:true,linksOrder:false,
    action:{kind:'ready',executor:'shell',command,directory:resolve('.'),status:false,stopOnError:true}
}));
const plan=valueOrThrow(normaliseExecutionPlan({isAbsolute},{candidates,edges:candidates.slice(1).map((c,i)=>edge(c.id,candidates[i]!.id,'script'))}));
async function outcome(fail:number|undefined){
    const result=valueOrThrow(await runExecutionPlan(plan,async c=>Number(c.id)===fail?errors('fixture failure'):value({kind:'completed'}),1));
    return publicationLifecycle('publish','1.2.3',plan,result,'2026-12-28-001-publish');
}
test('release journey reports all completed phases without asserting new registry uploads',async()=>{
    const lifecycle=await outcome(undefined);
    assert.equal(lifecycle.summary,'Release 1.2.3 operations: all six phases completed.');
    assert.equal(lifecycle.operations.length,9);
    assert.ok(lifecycle.operations.includes('Fetch release tags: 1 completed'));
    assert.deepEqual(lifecycle.recovery,[]);
});
test('each failure distinguishes completed, failed and unexecuted operations and gives stage-specific recovery',async()=>{
    for(const [index,hint] of [
        [0,/later release operations did not run/],
        [1,/Preparation may have changed/],
        [2,/Upload did not run/],
        [3,/commit or push may already have succeeded/],
        [4,/commit or push may already have succeeded/],
        [5,/Package upload may be partial/],
        [6,/Do not upload again/],
        [7,/Do not upload again/],
        [8,/do not repeat publication/]
    ] as const){
        const lifecycle=await outcome(index);
        for(const [i,operation] of lifecycle.operations.entries())
            assert.match(operation,i<index?/: 1 completed$/:i===index?/: 1 failed$/:/: 1 not run$/);
        assert.match(lifecycle.recovery.join('\n'),hint);
        assert.match(lifecycle.summary,/Release 1\.2\.3 operations:/);
    }
    const upload=await outcome(5);
    assert.match(upload.summary,/Package upload: 1 failed/);
    assert.match(upload.summary,/Tag and push: 2 not run/);
    assert.match(upload.recovery.join('\n'),/original dist artifacts/);
    assert.match(upload.recovery.join('\n'),/laoban publishPackages --build --session 2026-12-28-001-publish/);
    const tagPush=await outcome(7);
    assert.ok(tagPush.operations.includes('Create release tag: 1 completed'));
    assert.ok(tagPush.operations.includes('Push release tag: 1 failed'));
    assert.match(tagPush.recovery.join('\n'),/push only that tag/);
    assert.match(tagPush.recovery.join('\n'),/laoban tagRelease --build --session 2026-12-28-001-publish/);
    assert.doesNotMatch(tagPush.recovery.join('\n'),/laoban publishPackages --build/);
});
test('custom and incomplete plans never get speculative release restart instructions',()=>{
    const custom={...candidates[0]!,path:[],action:{...candidates[0]!.action,command:'custom release'}};
    const p=valueOrThrow(normaliseExecutionPlan({isAbsolute},{candidates:[custom],edges:[]}));
    const result:RunResult={succeeded:false,skipped:0,results:[{id:custom.id,kind:'failed',outcome:errors('custom failed')}]};
    const lifecycle=publicationLifecycle('publish',undefined,p,result);
    assert.deepEqual(lifecycle.operations,['publish (step 1): 1 failed']);
    assert.match(lifecycle.recovery.join('\n'),/Custom or incomplete release plan/);
    assert.doesNotMatch(lifecycle.recovery.join('\n'),/laoban (publishPackages|tagRelease|cleanupRelease)/);
});

test('compact terminal uses the complete phase-specific recovery advice, including the original session',async()=>{
    const evidence=createFailureEvidence('publish');evidence.releaseVersion='1.2.3';
    for(const [index,command] of [[5,'laoban publishPackages --build --session 2026-12-28-001-publish'],[7,'laoban tagRelease --build --session 2026-12-28-001-publish'],[8,'cleanupRelease --build']] as const){
        evidence.lifecycle=await outcome(index);
        const terminal=renderPublicationNextSteps(evidence,true);
        assert.ok(terminal.includes(command),terminal);
        for(const advice of evidence.lifecycle.recovery)assert.ok(terminal.includes(advice),terminal);
        assert.match(terminal,/git status --short/);
        assert.match(terminal,/laoban verifyPublish --version 1[.]2[.]3/);
        if(index!==5)assert.doesNotMatch(terminal,/laoban publishPackages --build/);
    }
    const planning=renderPublicationNextSteps(evidence,false);
    assert.match(planning,/No release commands were started/);
    assert.doesNotMatch(planning,/verifyPublish|cleanupRelease|tagRelease|publishPackages/);
    delete evidence.lifecycle;
    assert.match(renderPublicationNextSteps(evidence,true),/Inspect the recorded operations/);
});
