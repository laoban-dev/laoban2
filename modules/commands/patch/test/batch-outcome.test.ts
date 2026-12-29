import {test} from 'node:test';
import assert from 'node:assert/strict';
import {batchOutcome,deliveryOutcome} from '../src/delivery/batch-outcome';
import type {DeliveryAttempt} from '../src/delivery/batch-outcome';
import {formatBatchOutcome} from '../src/delivery/batch-presentation';

const verification={kind:'verify' as const,revision:'commit'};
const success:DeliveryAttempt={job:verification,result:{check:true,headMoved:false}};
const attention:DeliveryAttempt={job:{kind:'attention'},result:{}};
const skipped:DeliveryAttempt={result:{}};
const pending:DeliveryAttempt={job:verification,result:{}};
const inconclusive:DeliveryAttempt={job:verification,result:{check:true,headMoved:true}};
const failure:DeliveryAttempt={job:verification,result:{check:false},failure:{error:new Error('check failed')}};

test('completed evidence determines the outcome, not the presence of a session',()=>{
    assert.deepEqual([skipped,success,attention,pending,inconclusive,failure].map(deliveryOutcome),
        ['skip','success','attention','attention','attention','failure']);
    const result=batchOutcome([skipped,success,success,success,attention],0);
    assert.equal(result.failures.length,0);
    assert.equal(formatBatchOutcome(result),'Batch: 3 integrated and verified, 1 needs attention.\nNext: laoban task resolve\n');
});

test('pending or inconclusive checks are not verified; actual failures remain failures',()=>{
    const result=batchOutcome([success,pending,inconclusive,failure],1);
    assert.equal(result.verified,1);
    assert.equal(result.integrated,4);
    assert.equal(result.attention,3);
    assert.deepEqual(result.failures,[failure.failure]);
    assert.equal(formatBatchOutcome(result),'Batch: 4 integrated (1 verified), 3 needs attention, 1 failed.\nNext: laoban task resolve\n');
    assert.equal(formatBatchOutcome(batchOutcome([skipped],0)),'No new deliveries.\n');
    const recordingFailed:DeliveryAttempt={...success,failure:{error:undefined}};
    assert.equal(deliveryOutcome(recordingFailed),'failure');
    assert.equal(batchOutcome([recordingFailed],0).verified,0);
});

test('single definitive deliveries retain their own final output; attention still gives advice',()=>{
    const rebase:DeliveryAttempt={job:{kind:'rebase',revision:'commit',pkg:{
        path:'rebase.zip',patch:new Uint8Array(),message:'fix: rebase',
        manifest:{version:1,project:'@test/project',baseRevision:null,baseSnapshot:'review.zip',
            thread:{id:'review',title:'Review'},change:{id:'first',attempt:1}}
    }},result:{},failure:{error:new Error('conflict')}};
    for(const attempt of [success,failure,rebase]){
        const result=batchOutcome([skipped,attempt],0);
        assert.equal(formatBatchOutcome(result),'');
        assert.equal(result.failures.length,attempt.failure?1:0);
    }
    assert.equal(formatBatchOutcome(batchOutcome([attention],0)),'Batch: 1 needs attention.\nNext: laoban task resolve\n');
    assert.equal(formatBatchOutcome(batchOutcome([failure,attention],0)),
        'Batch: 1 integrated (0 verified), 1 needs attention, 1 failed.\nNext: laoban task resolve\n');
});
