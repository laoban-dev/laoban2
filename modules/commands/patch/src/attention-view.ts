import type {PatchServices} from './index';
import type {Scope} from './project-scope';
import type {ThreadView} from './threads/registry';
import type {VerificationState} from './attention';
import type {TaskPatch} from './task-activity';
import {resolutionLinks} from './task-activity';
import {identifyAttention,resolveAttention} from './attention-identification';
import {decideResolution} from './attention-selection';
import type {ResolutionDecision} from './attention-selection';
import {acquireAttentionEvidence} from './attention-evidence';
import type {AttentionEvidence} from './attention-evidence';
import {deliveryAttention,verificationAttention} from './attention-rows';

/** Assemble the evidence, identified rows and one operational decision.
 * Only this boundary checks whether the inspected HEAD is still current. */
export async function attention(s:PatchServices,q:Scope,knownThreads?:ThreadView[]){
    return attentionFromEvidence(s,q,await acquireAttentionEvidence(s,q,knownThreads));
}

export async function attentionFromEvidence(s:PatchServices,q:Scope,facts:AttentionEvidence){
    const a=s.patchAccess;
    const {threads,history,resolutions,plan,candidates,evidence,ancestor,verification,threadDeliveries,commits,normalised}=facts;
    const deliveries=await deliveryAttention(s,q,facts);
    const items=await verificationAttention(s,q,facts,deliveries);
    const current:VerificationState=verification.current;
    // The view is only a snapshot. Never call a changed HEAD green.
    const dirty=!!await a.status(q.root);
    const stable=await a.head(q.root)===q.head;
    const currentStatus=stable&&!dirty?current:'inconclusive';
    identifyAttention(items,history,resolutions,plan);
    const rawLinks=await resolutionLinks(history,resolutions,candidates.flatMap(c=>c.manifest&&c.manifest.project===q.project&&
        !['committed','superseded','wrong-project','already-applied','applied','invalid','ignored'].includes(c.state)?
        [{manifest:c.manifest,filename:a.fileName(c.path),state:c.state}]:[]),evidence,revision=>ancestor(revision,q.head),plan?.corrections);
    const {links,outstanding}=resolveAttention(items,history,rawLinks,plan);
    const decision=decideResolution({items:outstanding,history,links,plan});
    return {decision,project:q.project,revision:q.head,check:currentStatus,session:verification.session,dirty,headMoved:!stable,items:outstanding,threads,history,resolutions,links,evidence,ancestor,plan,threadDeliveries,commits,normalised};
}
export type AttentionView=Omit<Awaited<ReturnType<typeof attention>>,'history'|'decision'>&{history:TaskPatch[];decision?:ResolutionDecision};
