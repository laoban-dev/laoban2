import type {BatchOutcome} from './batch-outcome';

/** Display facts already decided by the batch outcome, not session errors. */
export function formatBatchOutcome(batch:BatchOutcome):string{
    if(!batch.count)return 'No new deliveries.\n';
    // A single definitive result already has its own delivery output.
    if(batch.count===1&&!batch.attention)return '';
    const parts=[
        batch.integrated?batch.integrated+' integrated'+(batch.integrated===batch.verified?' and verified':' ('+batch.verified+' verified)'):'',
        batch.attention?batch.attention+' needs attention':'',
        batch.failures.length?batch.failures.length+' failed'+(batch.rebases?' ('+batch.rebases+' rebase required)':''):''
    ].filter(Boolean);
    return 'Batch: '+parts.join(', ')+'.\n'+
        (batch.attention?'Next: laoban task resolve\n':'');
}
