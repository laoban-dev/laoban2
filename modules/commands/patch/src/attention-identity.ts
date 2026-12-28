import type {AttentionItem} from './index';
import {scopeKey} from './planner/investigation-evidence';

/** Exact identified row. Copies and projections preserve its value, not its
 * JavaScript object identity. Unscoped rows still distinguish attempts. */
export const attentionKey=(i:AttentionItem)=>JSON.stringify([
    scopeKey({targetSession:i.session,key:i.key,number:i.number,checkedRevision:i.checkedRevision??i.revision,failureIds:i.failureIds}),
    i.deliverySession,i.thread,i.change,i.attempt,i.state,i.session?undefined:i.filename
]);
