import type {DeliveryAssessments} from '../delivery/assessment';
import {taskPatches} from '../task-activity';
import type {DeliveryHistoryRecord} from '../index';
import {parseManifest} from '../delivery/manifest';
import {acceptedPresent,olderThanAcceptedPresent} from './present-acceptance';
import {subject} from '../delivery/commit-trailers';
import {sameLogicalChange} from '../delivery/manifest';
import {parseReceipt} from '../delivery/receipt';
import {reason} from '../diagnostics';
import type {Scope} from '../project-scope';
import type {ChangeManifest} from '../delivery/manifest';
import {threadViews} from '../threads/registry';
import type {ThreadReader,ThreadView} from '../threads/registry';
import {discover} from './discovery';
import type {DiscoveryAccess,DiscoveryServices,Discovered} from './discovery';
import type {Candidate,GitEntry,ThreeWayPatch} from './candidate';
import {matchHistory,matchLegacySubject,mergeCandidate,preferLatestAttempts} from './decisions';

export interface InboxAccess extends DiscoveryAccess,ThreadReader {
    readReceipt(root:string,gitDirectory?:string):Promise<unknown>;
    status(root:string):Promise<string>;
    recent(root:string,depth:number):Promise<readonly GitEntry[]>;
    history(root:string,id:string,thread?:string):Promise<readonly GitEntry[]>;
    patchId(root:string,patch:Uint8Array):Promise<string|undefined>;
    recentPatchIds(root:string,depth:number):Promise<readonly {patchId:string;revision:string}[]>;
    applyCheck(root:string,patch:Uint8Array,reverse?:boolean):Promise<string|null>;
    mergePatch(root:string,revision:string,patch:Uint8Array,gitDirectory?:string):Promise<ThreeWayPatch>;
}
export interface InboxServices extends DiscoveryServices {readonly patchAccess:InboxAccess;readDeliverySessions(root:string,project?:string,gitDirectory?:string):Promise<readonly DeliveryHistoryRecord[]>}
export async function scan(s:InboxServices,q:Scope,o:{file?:string},found?:readonly Discovered[],snapshot?:{history:readonly GitEntry[];threads:ThreadView[];rebases?:readonly ChangeManifest[]},records?:readonly DeliveryHistoryRecord[],assessments?:DeliveryAssessments):Promise<Candidate[]>{
    const a=s.patchAccess,raw=await a.readReceipt(q.root,q.gitDirectory),pending=parseReceipt(raw);
    // Only acquire repository state when a recognised, relevant delivery
    // exists. An empty inbox should not walk the whole working tree.
    let status:string|undefined,recent:readonly GitEntry[]|undefined,threads:ThreadView[]|undefined,patchIds:readonly {patchId:string;revision:string}[]|undefined;
    const candidates:Candidate[]=[];
    const history=taskPatches(records??await s.readDeliverySessions(q.root,q.project,q.gitDirectory),parseManifest,q.project,{},assessments);
    for(const {path,pkg:p,reason:invalid} of found??await discover(s,q,o)){
        try{
            if(!p){candidates.push({path,state:'invalid',reason:invalid??'Invalid delivery'});continue;}
            const m=p.manifest,base={path,manifest:m,pkg:p,subject:subject(p.message)};
            if(m.project!==q.project){candidates.push({...base,state:'wrong-project'});continue;}
            if(acceptedPresent(history,m)){candidates.push({...base,state:'ignored',reason:'Present delivery explicitly accepted; no integration or verification recorded'});continue;}
            if(olderThanAcceptedPresent(history,m)){candidates.push({...base,state:'superseded',reason:'A newer attempt was explicitly accepted'});continue;}
            recent??=snapshot?snapshot.history.slice(0,q.depth):await a.recent(q.root,q.depth);
            const historical=matchHistory(base,recent)??matchHistory(base,snapshot?.history??await a.history(q.root,m.change.id,m.thread.id));
            if(historical){candidates.push(historical);continue;}
            threads??=snapshot?.threads??await threadViews(a,q.root,q.gitDirectory);
            const threadState:NonNullable<Candidate['threadState']>=threads.find(t=>t.id===m.thread.id)?.state??'unknown';
            const delivery={...base,threadState};
            if(threadState==='closed'){candidates.push({...delivery,state:'closed-thread',reason:'Thread is closed; use patch thread reopen '+m.thread.id});continue;}
            if(pending){candidates.push({...delivery,state:sameLogicalChange(pending.manifest,m)&&pending.manifest.change.attempt===m.change.attempt?'applied':'blocked',
                blocker:{kind:'pending-delivery'},reason:'An interrupted delivery is pending; use patch receive to recover' });continue;}
            if(snapshot?.rebases?.some(r=>sameLogicalChange(r,m)&&r.change.attempt===m.change.attempt)){
                candidates.push({...delivery,state:'conflict',reason:'Rebase already recorded for this attempt'});continue;
            }
            status??=await a.status(q.root);
            if(status){candidates.push({...delivery,state:'blocked',blocker:{kind:'dirty-workspace',changes:status.split('\0').filter(Boolean)},reason:'Working tree or index is not clean'});continue;}
            const problem=await a.applyCheck(q.root,p.patch);
            if(!problem){candidates.push({...delivery,state:'new'});continue;}
            // Legacy/manual commits have no delivery trailers. A stable patch ID
            // is stronger than a subject; matching a subject alone is a diagnosis,
            // not proof that precisely the same change was integrated.
            let matched:GitEntry|undefined;
            try{
                const fingerprint=await a.patchId(q.root,p.patch);
                if(fingerprint){patchIds??=await a.recentPatchIds(q.root,q.depth);const hit=patchIds.find(x=>x.patchId===fingerprint&&recent!.some(r=>r.revision===x.revision));matched=recent.find(r=>r.revision===hit?.revision);}
            }catch{/* History fingerprint is optional; applicability still decides. */}
            if(matched){candidates.push({...delivery,state:'already-applied',matchedCommit:{revision:matched.revision,subject:subject(matched.message),evidence:'patch-id'}});continue;}
            const entry=matchLegacySubject(p.message,recent);
            if(entry){candidates.push({...delivery,state:'likely-applied',matchedCommit:{revision:entry.revision,subject:subject(entry.message),evidence:'subject'},reason:'Recent commit has the same subject; inspect before requesting a rebase\n'+problem});continue;}
            if(!await a.applyCheck(q.root,p.patch,true))candidates.push({...delivery,state:'present',reason:'Changes appear present without delivery metadata'});
            else {
                const merged=await a.mergePatch(q.root,q.head,p.patch,q.gitDirectory);
                candidates.push(mergeCandidate(delivery,merged,problem));
            }
        }catch(e){candidates.push({path,state:'invalid',reason:reason(e)});}
    }
    return preferLatestAttempts(candidates);
}
