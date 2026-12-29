import {test} from 'node:test';
import assert from 'node:assert/strict';
import {runDeliveryBatch} from '../src/delivery/batch-intake';
import {verifyCommitted} from '../src/delivery/verify-committed';
import type {AfterTransaction,VerificationJob} from '../src/delivery/batch-intake';
import type {DeliveryHistoryRecord,DeliveryResult,DeliverySession,PatchServices} from '../src';
import type {Scope} from '../src/project-scope';
import type {Discovered} from '../src/inbox/discovery';
import type {VerificationState} from '../src/attention';
import {defaultExecutionContext} from '@laoban/observability';

const revision=(n:number)=>String(n).repeat(40);
const pkg=(name:string):Discovered=>({path:name+'.zip',pkg:{path:name+'.zip',patch:new Uint8Array([1]),message:'fix: '+name,
    manifest:{version:1,project:'@test/project',baseRevision:revision(0),thread:{id:'review',title:'Review'},change:{id:name,attempt:1}}}});

/** Script transaction OUTCOMES at the existing receive boundary. This does
 * not implement Git, patch application, or history traversal. */
function intake(dispatch:boolean,names:string[],options:{move?:boolean;dirty?:boolean;wrongWorkerRevision?:boolean;failWorker?:boolean;interrupt?:boolean;previousRebase?:boolean}={}){
    const q:Scope={root:'/repo',project:'@test/project',incoming:'/downloads',head:revision(0),dispatch,depth:1,scanLimit:20};
    const found=names.map(pkg).reverse(),events:string[]=[],results:DeliveryResult[]=[],checks:{revision:string;state:VerificationState}[]=[];
    let head=q.head,locked=false,dirty='',output='',handover='',verbose=false;
    const print=(line:string)=>{output+=line;};
    const context=defaultExecutionContext(print);
    const access={
        lock:async<T>(_root:string,work:()=>Promise<T>)=>{
            assert.equal(locked,false);locked=true;events.push('lock');
            try{return await work();}finally{locked=false;events.push('unlock');}
        },
        head:async()=>head,history:async()=>[],readReceipt:async()=>undefined,status:async()=>dirty,fileName:(path:string)=>path,
    };
    const verifyPatch:PatchServices['verifyPatch']=async(_context,_root,onSession,_parent,evidence,worker)=>{
        if(!dispatch)assert.equal(locked,false);assert.equal(worker,dispatch);assert.ok(evidence?.delivery);
        const {filename,revision:checked}=evidence.delivery;
        assert.match(evidence.deliveryLabel??'',/^Review — #\d+$/);
        events.push('check:'+filename);onSession('check-'+filename);
        if(dispatch){evidence.onWorkerDispatch?.();await evidence.onWorkerAssigned?.('worker');evidence.onWorkerRevision?.(options.wrongWorkerRevision?revision(9):checked);}
        if(options.move)head=revision(9);
        if(options.dirty)dirty='M  source';
        if(options.failWorker&&filename==='first.zip'){evidence.onReport?.('failure.md');throw Error('worker failure');}
    };
    const services={
        patchAccess:access,output:print,error:print,verifyPatch,
        rebaseArchive:async(_c:unknown,_root:string,archive?:Parameters<PatchServices['rebaseArchive']>[2])=>{
            assert.equal(locked,false);events.push('archive');handover=new TextDecoder().decode(archive?.members[0]?.bytes);
            return 'handover.zip';
        },
        readDeliverySessions:async():Promise<DeliveryHistoryRecord[]>=>options.previousRebase?[{
            session:'2026-12-27-001-patch-receive',started:'2026-12-27T00:00:00Z',completed:'2026-12-27T00:00:01Z',succeeded:false,commandsSucceeded:false,evidenceSucceeded:false,invocation:{metadata:{command:'patch'}},
            completionMetadata:{delivery:{manifest:found[0]!.pkg!.manifest,filename:found[0]!.path,patchCheck:false,archive:'review.zip'}}
        }]:[],
        recordDelivery:async(_root:string,_action:string,result:DeliveryResult,work:(session:DeliverySession)=>Promise<void>)=>{
            results.push(result);
            await work({id:'session-'+results.length,rootCommand:'patch-receive',update:async()=>{
                events.push('phase:'+result.phase);
                if(result.verificationScope&&result.revision){
                    const state=result.checkCompletedAt?(result.headMoved?'inconclusive':result.check?'passed':'failed'):'pending';
                    if(!checks.some(c=>c.revision===result.revision&&c.state===state))checks.push({revision:result.revision,state});
                }
            }});
        }
    };
    const verify=(job:VerificationJob,result:DeliveryResult,session:DeliverySession,beforeHandover?:()=>Promise<void>)=>
        verifyCommitted(services,context,q,{revision:job.revision,filename:job.filename!,message:'fix: change'},result,session,beforeHandover,!verbose);
    return {q,found,events,results,checks,output:()=>output,handover:()=>handover,run:(deferCheck=false,full=false)=>{verbose=full;return runDeliveryBatch(services,q,{deferCheck,full},found,{
        receive:async(current,entries,result):Promise<AfterTransaction>=>{
            assert.equal(locked,true);assert.equal(current.head,head);
            const entry=entries[0]!,name=entry.pkg!.manifest.change.id;
            events.push('receive:'+name);
            if(name==='conflict')return {kind:'rebase',revision:head,pkg:entry.pkg!};
            if(options.interrupt&&name==='last'){dirty='M  source';throw Error('interrupted');}
            head=revision(names.indexOf(name)+1);
            Object.assign(result,{filename:entry.path,revision:head,manifest:entry.pkg!.manifest,patchNumber:names.indexOf(name)+1});
            return {kind:'verify',revision:head,filename:entry.path};
        },
        finish:async(job,result,session,beforeHandover)=>{
            assert.equal(locked,false);
            if(job?.kind==='rebase'){events.push('rebase');throw Error('conflict');}
            if(job?.kind==='verify')await verify(job,result,session,beforeHandover);
        },
        verify,
    });}};
}

for(const dispatch of [false,true])test('deferred batch never starts '+(dispatch?'worker':'local')+' verification, including a conflict',async()=>{
    const f=intake(dispatch,['first','conflict','last']);
    await assert.rejects(f.run(true),/conflict/);
    assert.deepEqual(f.events.filter(e=>e.startsWith('receive:')),['receive:first','receive:conflict','receive:last']);
    assert.deepEqual(f.checks,[]);
    assert.equal(f.events.some(e=>e.startsWith('check:')),false);
    assert.equal(f.results[0]?.phase,'check deferred');assert.equal(f.results[2]?.phase,'check deferred');
    assert.equal(f.results[0]?.revision,revision(1));assert.equal(f.results[2]?.revision,revision(3));
    assert.ok(f.results.every(r=>r.check===undefined));
    assert.match(f.output(),/2 integrated \(0 verified\), 2 needs attention, 1 failed \(1 rebase required\)/);
});

for(const move of [false,true])test('local batch checks once after intake; '+(move?'moving HEAD is inconclusive':'all members share final revision proof'),async()=>{
    const f=intake(false,['first','last'],{move});
    await f.run();
    assert.deepEqual(f.events.filter(e=>/^(receive|check):/.test(e)),['receive:first','receive:last','check:last.zip']);
    assert.deepEqual(f.checks,[{revision:revision(2),state:'pending'},{revision:revision(2),state:move?'inconclusive':'passed'}]);
    assert.ok(f.results.every(r=>r.check===true&&r.headMoved===move&&r.batch?.revision===revision(2)&&r.batch.members.length===2));
    assert.doesNotMatch(f.output(),/Verification queued|Local batch check includes/);
    assert.match(f.output(),/2 deliveries committed. Checking together at /);
    assert.match(f.output(),move?/check INCONCLUSIVE/:/2 integrated and verified/);
    if(move)assert.match(f.output(),/not proof for a single revision/);
});

test('interrupted intake never runs a local check on the incomplete batch',async()=>{
    const f=intake(false,['first','last','later'],{interrupt:true});
    await assert.rejects(f.run(),/interrupted/);
    assert.deepEqual(f.events.filter(e=>e.startsWith('receive:')),['receive:first','receive:last']);
    assert.deepEqual(f.checks,[]);
    assert.equal(f.results[0]?.phase,'check queued');
    assert.match(f.output(),/Local check deferred/);
});

test('failed worker check waits for intake before handover and later passing worker remains definitive',async()=>{
    const f=intake(true,['first','last'],{failWorker:true});
    await assert.rejects(f.run(),/worker failure/);
    assert.equal(f.results[0]?.check,false);assert.equal(f.results[0]?.archive,'handover.zip');
    assert.equal(f.results[1]?.check,true);assert.ok(f.results.every(r=>r.headMoved===false));
    assert.ok(f.events.indexOf('archive')>f.events.indexOf('receive:last'));
    assert.match(f.handover(),/Failure report: failure.md/);
    assert.match(f.output(),/2 integrated \(1 verified\), 1 failed/);
});

test('a dirty shared local check is inconclusive even when HEAD stays put',async()=>{
    const f=intake(false,['first','last'],{dirty:true});
    await f.run();
    assert.equal(f.checks.at(-1)?.state,'inconclusive');
    assert.ok(f.results.every(r=>r.headMoved===true));
});

for(const wrong of [false,true])test('worker verification uses pinned returned revision: '+(wrong?'mismatch is inconclusive':'correct pin survives developer HEAD movement'),async()=>{
    const f=intake(true,['first'],{move:true,wrongWorkerRevision:wrong});
    await f.run();
    assert.equal(f.checks.at(-1)?.state,wrong?'inconclusive':'passed');
    assert.equal(f.results[0]?.headMoved,wrong);
    assert.match(f.output(),/Review — #1 — verification queued at /);
    assert.match(f.output(),/Review — #1 → worker/);
    assert.match(f.output(),wrong?/check INCONCLUSIVE/:/check PASSED/);
});

test('previous rebase is skipped quietly, with detail only in full mode',async()=>{
    const normal=intake(false,['first'],{previousRebase:true});
    await normal.run();
    assert.equal(normal.output().trim(),'No new deliveries.');
    assert.deepEqual(normal.events,[]);
    const full=intake(false,['first'],{previousRebase:true});
    await full.run(false,true);
    assert.match(full.output(),/REBASE ALREADY REQUESTED  first.zip/);
    assert.match(full.output(),/awaiting a newer attempt \(2026-12-27-001-patch-receive\)/);
    assert.deepEqual(full.events,[]);
});
