import type {AttentionItem} from './index';

/** These are inbox admissions, not verification or interrupted integrations.
 * A number may identify a previous attempt, so do not infer receipt from it. */
export const awaitingReceipt=(item:AttentionItem)=>['ready','blocked','closed-thread','invalid'].includes(item.state);

export const isIgnored=(i:AttentionItem)=>i.ignoredPresent===true||i.investigationResult?.state==='ignored';
export const isRequested=(i:AttentionItem)=>i.investigationResult?.state==='requested';
export const isInvestigated=(i:AttentionItem)=>i.investigationResult?.state==='no-change';
export const isUnrequested=(i:AttentionItem)=>!i.investigationResult||i.investigationResult.state==='unrequested';
export const resolutionReceipt=(i:AttentionItem)=>{
    const r=i.investigationResult;
    return r?.ignored??(r?.noChange?undefined:r?.request??r?.unconfirmed);
};

/** The CLI's existing JSON fields are a compatibility projection, not inputs
 * to decisions. Keep the original receipt and correction number visible. */
export function attentionItemJson(i:AttentionItem){
    const {investigationResult,correction,...item}=i;
    return {...item,resolution:resolutionReceipt(i),
        investigation:investigationResult?.noChange,correctionNumber:correction?.response.number};
}
