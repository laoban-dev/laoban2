import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
import {test} from 'node:test';
import assert from 'node:assert/strict';
test('numbered names retain ZIP semantics, ignore unrelated suffixes, preserve order invariance and do not wrap',()=>{
    const {nextSequenceNumber}=require('../src');
    const names=['date-001.zip','date-009.zip','date-1000.zip','date-999-other','yesterday-9000.zip','date-999x.zip','date-.zip'];
    assert.equal(nextSequenceNumber('date-',names,/^\.zip$/),'1001');
    assert.equal(nextSequenceNumber('date-',[...names].reverse(),/^\.zip$/),'1001');
    assert.equal(nextSequenceNumber('date-',names,/^-[a-z]+$/),'1000');
    assert.equal(nextSequenceNumber('new-',names,/^\.zip$/),'001');
    assert.equal(nextSequenceNumber('date-',['date-999999999999999999999.zip'],/^\.zip$/),'1000000000000000000000');
});
