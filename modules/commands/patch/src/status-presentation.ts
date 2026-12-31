import type {Output} from '@laoban/observability';
import type {AttentionView} from './index';
import {resolutionDecision} from './attention-selection';
import {attentionOutcomes} from './attention-outcomes';
import {acquireRecoveries,visibleRecoveries,projectPatchStatus,projectThreads,projectTaskStatus} from './status-model';
import {projectTaskOverview} from './task-overview-model';
import {renderPatchStatus,renderThreads,renderTaskStatus} from './status-render';
import type {StatusOptions} from './status-render';

/** Orchestration only: acquire evidence, derive the result, then render it. */
export async function presentAttention(view:AttentionView,o:StatusOptions,limit:number,output:Output){
    renderPatchStatus(projectPatchStatus(view,await acquireRecoveries(view),limit,!!o.full&&!o.json),o,output);
}
export function presentThreads(view:AttentionView,o:StatusOptions,output:Output){
    renderThreads(projectThreads(view,o.all),o,output);
}
export async function taskStatusProjection(view:AttentionView,pattern:string|undefined,o:StatusOptions){
    const decision=resolutionDecision(view);
    const compact=pattern===undefined&&!o.full;
    const model=projectTaskStatus(view,pattern,!!o.all,decision,!compact&&!o.json);
    const recovered=compact?visibleRecoveries(view.items,await acquireRecoveries(view)):[];
    const overview=compact?projectTaskOverview(model.rows.map(r=>({...r,thread:view.threads.find(t=>t.id===r.id),lastDelivery:view.threadDeliveries.get(r.id)})),
        attentionOutcomes(view.items,view.links,view.history,decision),view.plan,recovered):undefined;
    return {model,overview,recovered,decision};
}
export async function presentTaskStatus(view:AttentionView,pattern:string|undefined,o:StatusOptions,output:Output){
    const {model,overview,recovered,decision}=await taskStatusProjection(view,pattern,o);
    renderTaskStatus(model,overview,recovered,decision,pattern,o,output);
}
