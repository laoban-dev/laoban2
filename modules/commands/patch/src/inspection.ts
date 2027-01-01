import type {PatchServices,AttentionView} from './index';
import {checkedRevision} from './attention';
import {scope} from './project-scope';
import {attentionFromEvidence} from './attention-view';
import {acquireAttentionEvidence} from './attention-evidence';
import type {AttentionEvidence} from './attention-evidence';
import {projectPatchStatus,projectThreads} from './status-model';
import {taskStatusProjection} from './status-presentation';
import {patchStatusJson,taskStatusJson} from './status-render';
import {headAdvice} from './task-overview-model';
import {formatHeadAdvice} from './task-overview';
import {formatRecommendation} from './resolution-recommendation';
import {deliveryCommitDetails} from './delivery/commit-trailers';
import {releaseHistory,releaseTags} from './releases/history';
import type {ReleaseComparison} from './releases/history';
import type {ReleaseAccess} from './releases/acquire';
import {taskActivityProjection} from './task-activity-inspection';
import {ignoredDeliveryEvidence} from './ignored-delivery-inspection';

/** One planner snapshot, shared with the command line. No receipt, lifecycle,
 * verification or session mutation is performed by this query. */
function verificationRows(view:AttentionView){
    return view.normalised?.verification.map(v=>({revision:v.revision,session:v.session,state:v.outcome,wholeProject:v.wholeProject}))??
        view.evidence.map(v=>({revision:checkedRevision(v),session:v.batch?.session??v.session,state:v.state,wholeProject:undefined}));
}
export async function deliveryInspection(view:AttentionView){
    const {model,overview,recovered,decision}=await taskStatusProjection(view,undefined,{all:true,json:true});
    const patchModel=projectPatchStatus(view,recovered,5);
    const patches=patchStatusJson(patchModel);
    const tasks=taskStatusJson(model,overview!,recovered,decision);
    return {tasks,patches,ignored:ignoredDeliveryEvidence(patchModel.outcomes.ignored),threads:projectThreads(view,true),next:formatRecommendation(model.next).trim()||formatHeadAdvice(headAdvice(model.head)),history:view.history,verification:verificationRows(view),
        commits:[...view.commits].map(([revision,message])=>({revision,message,delivery:deliveryCommitDetails(message)}))};
}

async function taskReleaseComparison(access:Pick<ReleaseAccess,'releaseTags'>,root:string,facts:AttentionEvidence,view:AttentionView):Promise<ReleaseComparison|undefined>{
    const history=facts.revisionHistory;
    if(!history?.commits||history.head!==view.revision||view.headMoved)return;
    try{
        const tags=releaseTags(await access.releaseTags(root));
        // The changes operation only needs HEAD ancestry. Do not acquire
        // histories of off-HEAD tags or reread the planner's sessions.
        return releaseHistory({history:{...history,commits:history.commits},tags,dirty:view.dirty,sessions:facts.records}).changes();
    }catch{return undefined;}
}

export const deliveryInspectionQuery=(services:PatchServices,root:string,releases:Pick<ReleaseAccess,'releaseTags'>)=>async(includeActivity=false)=>{
    const q=await scope(services,{directory:root});
    const facts=await acquireAttentionEvidence(services,q);
    const view=await attentionFromEvidence(services,q,facts);
    const data=await deliveryInspection(view);
    if(!includeActivity)return data;
    const comparison=await taskReleaseComparison(releases,q.root,facts,view);
    return {...data,activity:taskActivityProjection(data.tasks.overview.rows,comparison)};
};
