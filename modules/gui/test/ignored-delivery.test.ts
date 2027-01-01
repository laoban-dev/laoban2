import {test} from 'node:test';
import assert from 'node:assert/strict';
import type {IgnoredDelivery} from '../src/delivery-inspection';
import {ignoredHref,ignoredRows,ignoredScope} from '../src/browser/ignored-delivery-model';
import {pageFor,selectionFor} from '../src/browser/navigation';

const item=(filename:string,taskId?:string):IgnoredDelivery=>({row:{number:7,filename,state:'present'},taskId,task:taskId??'Unattributed',
    status:'present',kind:'already-present',responses:[]});
const rows=[item('first.zip','gui'),item('second.zip','workers'),item('check')];
test('ignored links open the exact project or task subset, retaining unattributed and repeated-number evidence',()=>{
    const global=ignoredHref(),scoped=ignoredHref('gui');
    assert.equal(pageFor(global),'patches');
    assert.deepEqual(ignoredScope(selectionFor(global)),{taskId:undefined});
    assert.deepEqual(ignoredScope(selectionFor(scoped)),{taskId:'gui'});
    assert.deepEqual(ignoredRows(rows),rows);
    assert.deepEqual(ignoredRows(rows,'gui'),[rows[0]]);
    assert.deepEqual(ignoredRows(rows,'unknown'),[]);
    assert.equal(ignoredScope(undefined),undefined);
    assert.equal(ignoredScope('ordinary'),undefined);
});
