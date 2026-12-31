import type {PatchServices,AttentionView} from './index';
import {checkedRevision} from './attention';
import {scope} from './project-scope';
import {attention} from './attention-view';
import {projectPatchStatus,projectThreads} from './status-model';
import {taskStatusProjection} from './status-presentation';
import {patchStatusJson,taskStatusJson} from './status-render';
import {headAdvice} from './task-overview-model';
import {formatHeadAdvice} from './task-overview';
import {formatRecommendation} from './resolution-recommendation';
import {deliveryCommitDetails} from './delivery/commit-trailers';

/** One planner snapshot, shared with the command line. No receipt, lifecycle,
 * verification or session mutation is performed by this query. */
function verificationRows(view:AttentionView){
    return view.normalised?.verification.map(v=>({revision:v.revision,session:v.session,state:v.outcome,wholeProject:v.wholeProject}))??
        view.evidence.map(v=>({revision:checkedRevision(v),session:v.batch?.session??v.session,state:v.state,wholeProject:undefined}));
}
export async function deliveryInspection(view:AttentionView){
    const {model,overview,recovered,decision}=await taskStatusProjection(view,undefined,{all:true,json:true});
    const patches=patchStatusJson(projectPatchStatus(view,recovered,5));
    const tasks=taskStatusJson(model,overview!,recovered,decision);
    return {tasks,patches,threads:projectThreads(view,true),next:formatRecommendation(model.next).trim()||formatHeadAdvice(headAdvice(model.head)),history:view.history,verification:verificationRows(view),
        commits:[...view.commits].map(([revision,message])=>({revision,message,delivery:deliveryCommitDetails(message)}))};
}
export const deliveryInspectionQuery=(services:PatchServices,root:string)=>async()=>
    deliveryInspection(await attention(services,await scope(services,{directory:root})));
