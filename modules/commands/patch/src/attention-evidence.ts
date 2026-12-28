import type {PatchServices} from './index';
import type {Scope} from './project-scope';
import {threadViews} from './threads/registry';
import type {ThreadView} from './threads/registry';
import {parseReceipt} from './delivery/receipt';
import {parseManifest} from './delivery/manifest';
import {deliveryCommitDetails,subject} from './delivery/commit-trailers';
import {scan} from './inbox/applicability';
import {revisionAncestry} from './planner/history';
import {planResolution} from './planner/resolution-planner';
import {taskPatches,resolutionActivities} from './task-activity';
import {verificationEvidence,rebaseEvidence,unresolvedVerification} from './attention';
import {projectVerification} from './planner/status-verification';

/** Read each source once. Retain the normalised facts and domain results in
 * one snapshot; neither status nor execution re-acquires them. */
export async function acquireAttentionEvidence(s:PatchServices,q:Scope,knownThreads?:ThreadView[]){
    const a=s.patchAccess;
    const [records,threads,receipt,revisionHistory]=await Promise.all([
        s.readDeliverySessions(q.root,q.project,q.gitDirectory),knownThreads??threadViews(a,q.root,q.gitDirectory),a.readReceipt(q.root,q.gitDirectory).then(parseReceipt),a.revisionHistory?.(q.root,q.head)]);
    const ancestry=revisionHistory&&revisionAncestry(revisionHistory);
    const reachable=ancestry?.ancestors(q.head);
    // A single revision snapshot replaces the per-pair merge-base processes.
    const ancestor=async(x:string,y:string)=>ancestry&&revisionHistory?.complete&&reachable?.has(y)?
        ancestry.contains(x,y):a.isAncestor(q.root,x,y);
    const rebases=rebaseEvidence(records,parseManifest);
    const [candidates,normalised]=await Promise.all([
        scan(s,q,{},undefined,revisionHistory?.commits?{history:revisionHistory.commits,threads,rebases:rebases.map(r=>r.manifest)}:undefined,records),
        revisionHistory&&s.readPlannerEvidence?.(q.root,q.project,records,q.gitDirectory)]);
    const plan=normalised&&revisionHistory?planResolution(normalised,revisionHistory):undefined;
    const commits=new Map(revisionHistory?.commits?.map(c=>[c.revision,c.message]));
    const history=taskPatches(records,parseManifest,q.project).map(p=>{
        const raw=p.revision?commits.get(p.revision):undefined;
        const message=p.message??(raw?deliveryCommitDetails(raw)?.message??raw:undefined);
        return {...p,message,subject:p.subject??(message?subject(message):undefined)};
    }),resolutions=resolutionActivities(records);
    const historyNumbers=new Map(history.map(p=>[p.key,p.number] as const));
    const threadDeliveries=new Map(threads.flatMap(t=>{
        const raw=t.revision?commits.get(t.revision):undefined,details=raw?deliveryCommitDetails(raw):undefined;
        if(!details||details.thread!==t.id||!t.deliveryFile)return [];
        return [[t.id,{...details,filename:t.deliveryFile,number:historyNumbers.get(details.key)}] as const];
    }));
    const evidence=verificationEvidence(records);
    // Existing thread verification metadata remains useful after session pruning.
    // Prefer actual session evidence whenever it is available for that revision.
    for(const t of threads)if(t.check&&t.check.state!=='pending'&&!evidence.some(e=>e.revision===t.check!.revision)){
        evidence.push({revision:t.check.revision,state:t.check.state,filename:t.deliveryFile,thread:t.id});
    }
    const legacyNeeded=!plan||!plan.headSession||evidence.some(e=>!e.session);
    const legacy=legacyNeeded?await unresolvedVerification(evidence,q.head,ancestor):{current:'unverified' as const,rows:[]};
    const verification=plan&&normalised?projectVerification(plan,normalised,evidence,legacy):legacy;

    return {records,threads,receipt,revisionHistory,ancestor,rebases,candidates,normalised,plan,commits,history,resolutions,threadDeliveries,evidence,verification};
}
export type AttentionEvidence=Awaited<ReturnType<typeof acquireAttentionEvidence>>;
