import {test} from 'node:test';
import assert from 'node:assert/strict';
import {decodeProfile} from '@laoban/session';
import type {ProfileRecord,OperationProfile} from '@laoban/session';
import {compileHistoryQuery} from '../src/history-command';
import {summariseOperationProfile,renderOperationProfile} from '../src/operation-profile';

const earlier='2026-12-27-001-check',latest='2026-12-27-002-check';
const record=(session:string,instance:string,operations?:OperationProfile):ProfileRecord=>({
    schemaVersion:1,session,instance,invocation:'check',script:'test',step:2,directory:'.',
    finishedAt:session===earlier?'2026-12-27T01:00:00.000Z':'2026-12-27T02:00:00.000Z',
    durationNs:100,...(operations?{operations}:{})
});
test('operation profile selects a single historical session and preserves incomplete evidence',()=>{
    const old=record(earlier,'old',{samples:{'git.status':[100]},incomplete:0});
    const first=record(latest,'a',{samples:{'git.status':[1,2],'git.show':[3]},incomplete:1});
    const second=record(latest,'b',{samples:{'git.status':[4]},incomplete:2});
    const records=[second,old,first,record(latest,'unprofiled')];
    const summary=summariseOperationProfile(records);
    assert.equal(summary.session,latest);
    assert.equal(summary.completed,4);
    assert.equal(summary.totalNs,10);
    assert.equal(summary.incomplete,3);
    assert.deepEqual(summary.samples.get('git.status'),[4,1,2]);
    assert.equal(summariseOperationProfile(records,earlier).completed,1);
    assert.match(renderOperationProfile('.',records,'2026-12-27-003-check',false,false),/No Git process profile recorded/);
    assert.ok('errors' in compileHistoryQuery('profile',{operation:'git',module:'foo'}));
    assert.ok('errors' in compileHistoryQuery('profile',{operation:'unknown'}));
});

test('profile decoder accepts old records and rejects invalid operation evidence',()=>{
    const old=record(earlier,'old');
    const modern=record(latest,'new',{samples:{'git.status':[0,12]},incomplete:1});
    assert.deepEqual(decodeProfile(old),{value:old});
    assert.deepEqual(decodeProfile(modern),{value:modern});
    for(const operations of [{samples:{'git.status':[-1]},incomplete:0},
        {samples:{'git.status':[1.5]},incomplete:0},{samples:{'git.status':[]},incomplete:0},
        {samples:{'git.private argument':[1]},incomplete:0},{samples:{},incomplete:-1}]){
        assert.ok('errors' in decodeProfile({...old,operations}));
    }
});
