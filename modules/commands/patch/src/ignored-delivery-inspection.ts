import type {AttentionOutcome} from './attention-outcomes';
import {unattributed} from './attention-outcomes';
import {attentionItemJson} from './attention-receipts';
import {itemTask,statusLabel} from './attention-actions';

/** Retain exact evidence from the CLI's ignored outcome group; never join
 * actions to a delivery by its potentially reused number or filename. */
export function ignoredDeliveryEvidence(outcomes:readonly AttentionOutcome[]){
    return outcomes.map(({item})=>({
        row:attentionItemJson(item),taskId:unattributed(item)?undefined:item.thread,
        task:itemTask(item),status:statusLabel(item),
        kind:item.ignoredPresent?'already-present' as const:'investigation' as const,
        ignoreSession:item.investigationResult?.ignored?.session??(item.ignoredPresent?item.session:undefined),
        responses:item.responses??[]
    }));
}
