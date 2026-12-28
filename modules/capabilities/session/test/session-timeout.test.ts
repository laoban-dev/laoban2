import {test} from 'node:test';
import assert from 'node:assert/strict';
import {errors,value,valueOrThrow} from '@laoban/errors';
import {sessionLifecycle,classifySessionTimeout,withIncompleteSessionTimeout,defaultIncompleteSessionTimeoutMinutes} from '../src';
import type {SessionDataAccess,SessionHistoryRecord} from '../src';

const started='2026-12-27T12:00:00.000Z';
const unfinished:SessionHistoryRecord={session:'2026-12-27-001-check',started,completed:null,succeeded:null,commandsSucceeded:null,evidenceSucceeded:null,invocation:null};
const at=(s:string)=>new Date(s);

test('timeout boundary is based on start, never changes completion or success, and late outcomes take precedence',()=>{
    assert.equal(defaultIncompleteSessionTimeoutMinutes,1440);
    assert.equal(sessionLifecycle(unfinished,at('2026-12-27T12:59:59.999Z'),60),'incomplete');
    const boundary=at('2026-12-27T13:00:00.000Z');
    assert.equal(sessionLifecycle(unfinished,boundary,60),'timed-out');
    const timed=classifySessionTimeout(unfinished,boundary,60);
    assert.deepEqual(timed,{...unfinished,timedOut:true});
    assert.deepEqual(classifySessionTimeout(timed,boundary,61),unfinished);
    assert.equal(unfinished.timedOut,undefined);
    assert.equal(sessionLifecycle(unfinished,at('2026-12-27T11:00:00Z'),60),'incomplete');
    for(const succeeded of [true,false,null]){
        const completed:SessionHistoryRecord={...timed,completed:'2026-12-27T14:00:00Z',succeeded};
        assert.equal(sessionLifecycle(completed,at('2026-12-29T00:00:00Z'),60),'completed');
        assert.equal(classifySessionTimeout(completed,at('2026-12-29T00:00:00Z'),60).timedOut,undefined);
    }
});

test('missing start uses the end of the allocation UTC day; unknown or invalid dates stay unknown',()=>{
    const missing={...unfinished,started:null};
    assert.equal(sessionLifecycle(missing,at('2026-12-28T00:59:59.999Z'),60),'incomplete');
    assert.equal(sessionLifecycle(missing,at('2026-12-28T01:00:00.000Z'),60),'timed-out');
    for(const session of ['001-check','2026-02-30-001-check','2026-99-01-001-check']){
        assert.equal(sessionLifecycle({...missing,session},at('2026-12-29T00:00:00Z'),60),'incomplete');
    }
});

test('decorator reevaluates policy and injected time on every acquisition, preserves warnings and late result',async()=>{
    let now=at('2026-12-27T12:59:00Z'),minutes=60,row=unfinished,clockCalls=0,reads=0;
    const data:SessionDataAccess={history:async()=>{reads++;return {...value([row]),warnings:['record warning']};},
        invocation:async()=>undefined,activity:async()=>({active:true,events:[{kind:'progress'}]}),
        invocationIds:async()=>[],invocationMetadata:async()=>undefined,result:async()=>undefined,
        plan:async(root,session,invocation)=>({root,session,invocation})};
    const wrapped=withIncompleteSessionTimeout(data,async root=>{assert.equal(root,'workspace');return {...value(minutes),warnings:['config warning']};},
        {currentTime:()=>{clockCalls++;return now;}});
    const first=await wrapped.history('workspace');
    assert.deepEqual(valueOrThrow(first),[unfinished]);
    assert.deepEqual(first.warnings,['config warning','record warning']);
    now=at('2026-12-27T13:00:00Z');
    assert.equal(valueOrThrow(await wrapped.history('workspace'))[0]?.timedOut,true);
    minutes=120;
    assert.deepEqual(valueOrThrow(await wrapped.history('workspace')),[unfinished]);
    minutes=60;
    row={...unfinished,completed:'2026-12-27T13:00:00Z',succeeded:true};
    assert.deepEqual(valueOrThrow(await wrapped.history('workspace')),[row]);
    assert.equal(reads,4);assert.equal(clockCalls,4);
    // Raw activity and result evidence remain untouched by derived time policy.
    assert.deepEqual(await wrapped.activity('workspace',row.session,true),{active:true,events:[{kind:'progress'}]});
    assert.equal(await wrapped.result('workspace',row.session),undefined);
    assert.deepEqual(await wrapped.plan('workspace',row.session,'001-check'),{root:'workspace',session:row.session,invocation:'001-check'});
    const unavailable=withIncompleteSessionTimeout(data,async()=>errors('invalid setting'),{currentTime:()=>assert.fail('no clock on failure')});
    assert.deepEqual(await unavailable.history('workspace'),errors('invalid setting'));assert.equal(reads,4);
    const failed=withIncompleteSessionTimeout({...data,history:async()=>errors('no history')},async()=>value(60),{currentTime:()=>assert.fail('no clock on failure')});
    assert.deepEqual(await failed.history('workspace'),errors('no history'));
});
