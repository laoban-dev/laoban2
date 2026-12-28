import type {ExecutionContext} from '@laoban/observability';
import type {DeliveryResult,DeliverySession,PatchServices,PatchAccess} from '../index';
import type {Scope} from '../project-scope';
import type {Package} from './package';
import type {Discovered} from '../inbox/discovery';
import {parseManifest} from './manifest';
import {parseReceipt} from './receipt';
import {containsChange,containsSupersession} from './commit-trailers';
import {acceptedPresent,olderThanAcceptedPresent} from '../inbox/present-acceptance';
import {taskPatches} from '../task-activity';
import {rebaseEvidence} from '../attention';
import {groupArrivals} from '../inbox/decisions';
import {show} from '../inbox/presentation';
import {requestedRebase,rebaseRequestMessage} from '../inbox/recorded-rebases';
import {localVerificationBatch} from './local-batch';
import {captureIntegrationImpact} from '../evidence/integration';
import {deliveryProgressLabel} from './progress';
import type {DeliveryProgressTask} from './progress';

export type VerificationJob={readonly kind:'verify';readonly revision:string;readonly filename?:string;readonly message?:string;readonly task?:DeliveryProgressTask};
export type RebaseJob={readonly kind:'rebase';readonly revision:string;readonly pkg:Package;readonly problem?:string;readonly conflicts?:readonly string[]};
export type AfterTransaction=VerificationJob|RebaseJob|{readonly kind:'attention'}|undefined;
interface BatchServices extends Pick<PatchServices,'readDeliverySessions'|'recordDelivery'|'impactService'|'output'> {
    patchAccess:Pick<PatchAccess,'lock'|'head'|'history'|'readReceipt'|'status'|'fileName'>;
}
interface BatchOptions {full?:boolean;deferCheck?:boolean}
interface BatchJobs {
    receive(current:Scope,entries:readonly Discovered[],result:DeliveryResult,session:DeliverySession):Promise<AfterTransaction>;
    finish(job:AfterTransaction,result:DeliveryResult,session:DeliverySession,beforeHandover?:()=>Promise<void>):Promise<void>;
    verify(job:VerificationJob,result:DeliveryResult,session:DeliverySession):Promise<void>;
}
export async function deferVerification(s:Pick<PatchServices,'output'>,result:DeliveryResult,session:DeliverySession){
    result.phase='check deferred';await session.update?.();
    s.output('Verification deferred — '+deliveryProgressLabel(result)+'; committed revision retained.\n');
}
/** One intake snapshot, oldest arrival first. Every actual applicability check
 * is repeated against HEAD inside its own transaction. Local checks are batched;
 * committed-revision worker checks can overlap both intake and other checks. */
export async function runDeliveryBatch(s:BatchServices,q:Scope,o:BatchOptions,found:readonly Discovered[],jobs:BatchJobs,context?:ExecutionContext){
    const a=s.patchAccess;
    const records=await s.readDeliverySessions(q.root,q.project,q.gitDirectory);
    const rebases=rebaseEvidence(records,parseManifest),history=taskPatches(records,parseManifest,q.project);
    const {groups,invalid}=groupArrivals(found,q.project);
    for(const entry of invalid)show(s,[entry],o);
    const scheduled:Promise<void>[]=[];
    const failures:unknown[]=[];
    const local=localVerificationBatch();
    let closeIntake!:()=>void;
    const intakeComplete=new Promise<void>(resolve=>{closeIntake=resolve;});
    let integrated=0,rebased=0,attempted=0,attention=invalid.length>0;
    // Treat a failure before a Git transaction completed as terminal for intake;
    // the recovery receipt/working tree may need human intervention.
    const launch=async(entries:readonly Discovered[])=>{
        const result:DeliveryResult={phase:'integrating'};
        let signal!: (job:AfterTransaction|undefined)=>void;
        const transactionDone=new Promise<AfterTransaction|undefined>(resolve=>{signal=resolve;});
        let transactionFinished=false;
        const done=s.recordDelivery(q.root,'receive',result,async session=>{
            const job=await a.lock(q.root,async()=>{
                const current={...q,head:await a.head(q.root)};
                return jobs.receive(current,entries,result,session);
            },q.gitDirectory);
            transactionFinished=true;
            await captureIntegrationImpact(s.impactService,q.root,result,session,context);
            if(job?.kind==='verify'&&o.deferCheck){
                signal(job);await deferVerification(s,result,session);return;
            }
            if(!q.dispatch&&job?.kind==='verify'){
                const joined=local.join({revision:job.revision,filename:job.filename??result.filename!,result,session});
                s.output('Verification queued — '+deliveryProgressLabel(result)+' (local batch)\n');
                signal(job);await joined;return;
            }
            signal(job);
            await jobs.finish(job,result,session,q.dispatch?()=>intakeComplete:undefined);
        }).catch(error=>{failures.push(error);}).finally(()=>{if(!transactionFinished)signal(undefined);});
        scheduled.push(done);
        const job=await transactionDone;
        if(!transactionFinished){attempted++;await done;return false;}
        if(job)attempted++;
        if(job?.kind==='attention')attention=true;
        if(job?.kind==='verify')integrated++;
        if(job?.kind==='rebase')rebased++;
        // Rebase ZIP acquisition is outside the lock, but finish it before
        // this batch changes HEAD again. Local checks start after intake.
        if(job?.kind!=='verify'||o.deferCheck)await done;
        return true;
    };
    try{
        // Recover a pending receipt independently of whether its download exists.
        if(parseReceipt(await a.readReceipt(q.root,q.gitDirectory))&&!await launch([]))return;
        for(const entries of groups.values()){
            const m=entries[0]!.pkg!.manifest;
            if(acceptedPresent(history,m)||olderThanAcceptedPresent(history,m))continue;
            const messages=(await a.history(q.root,m.change.id,m.thread.id)).map(e=>e.message);
            if(containsChange(messages,m)||containsSupersession(messages,m))continue;
            const previous=requestedRebase(rebases,m);
            if(previous){if(o.full)s.output('REBASE ALREADY REQUESTED  '+a.fileName(entries[0]!.path)+'\n'+rebaseRequestMessage(previous.session));continue;}
            // An already-closed task or ambiguous duplicate must not prevent
            // independent work. A dirty tree or receipt, however, is unsafe.
            const ok=await launch(entries);
            if(!ok&&(await a.readReceipt(q.root,q.gitDirectory)||await a.status(q.root)))break;
        }
        if(!attempted&&!attention)s.output('No new deliveries.\n');
        if(invalid.length)s.output('Next: laoban task resolve\n');
    }finally{
        closeIntake();
        if(!q.dispatch&&!o.deferCheck)await local.verify(async()=>!await a.readReceipt(q.root,q.gitDirectory)&&!await a.status(q.root),
            m=>jobs.verify({kind:'verify',revision:m.revision,filename:m.filename},m.result,m.session),s.output);
        await Promise.all(scheduled);
        if(attempted>1)s.output('Batch: '+integrated+' integrated, '+rebased+' rebase required, '+failures.length+' unsuccessful delivery session(s).\n');
        if(failures.length)throw failures[0];
    }
}
