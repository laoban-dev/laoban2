import type {Clock, ExecutionContext} from '../src/index';
import {
    parseFocus, isFocused, selectFocused, newMemoryOutput, noDebugging, debug, withDebugLogging,
    newInMemoryMetrics, noMetrics, increment, record, withMetrics, summariseSamples, formatMetrics,
    noProfiling, newInMemoryProfiling, profileToOutput, profileToMetrics, withProfiling, withSyncProfiling, formatProfileSummary,
    defaultExecutionContext, withOutput, debugMessage, logMessage
} from '../src/index';
import {test} from 'node:test';
import assert from 'node:assert/strict';

const fail = () => {throw new Error('must not be called')};
const identity = async <T>(x: T): Promise<T> => x;
const noop = async () => undefined;
const fakeClock = (times: number[]): Clock => ({currentTime: fail, monotonicNanoseconds: () => {
    assert.ok(times.length, 'unexpected clock read'); return times.shift()!;
}});

test('Haskell focus contract: empty, trimmed, deduplicated, flat, case-sensitive selection', () => {
    const selection = parseFocus(' template, scripts,,template , files ');
    assert.deepEqual(selection, new Set(['files','template','scripts']));
    assert.equal(isFocused(parseFocus(' , '), 'any'), true);
    for (const name of ['zip','template.parse','Template']) assert.equal(isFocused(selection,name),false);
    assert.equal(isFocused(selection,'template'),true);
    const selected = selectFocused(selection, 2, 1);
    assert.equal(selected('files'),1); assert.equal(selected('zip'),2);
});

test('output writes exact text, and debugging only evaluates enabled messages', async () => {
    const {write,read} = newMemoryOutput();
    write('prefix'); write('\n');
    const enabled = (system: string) => isFocused(parseFocus('template,scripts,files'), system);
    assert.equal(noDebugging('files'),false);
    debug(enabled, write, 'template', () => 'compiling');
    debug(enabled, write, 'zip', fail);
    const run = withDebugLogging(enabled,write,'scripts',(n: number)=>'input '+n,n=>'result '+n,async n=>n+1);
    assert.equal(await run(4),5);
    const quiet = withDebugLogging<[number], number>(enabled,write,'zip',fail,fail,identity);
    assert.equal(quiet,identity); assert.equal(await quiet(7),7);
    assert.equal(read(),'prefix\n[template] compiling\n[scripts] input 4\n[scripts] result 5\n');
});

test('debugging propagates failure without a successful result description', async () => {
    const {write,read} = newMemoryOutput();
    const failure = Error('broken');
    await assert.rejects(withDebugLogging(()=>true,write,'files',()=> 'input',fail,async()=>{throw failure;})(),e=>e===failure);
    assert.equal(read(),'[files] input\n');
});

test('metrics count attempts, returned failure and thrown failure, preserving result identity', async () => {
    const {metrics,snapshot} = newInMemoryMetrics();
    increment(metrics,'calls',2);increment(metrics,'calls',3);record(metrics,'size',1.5);record(metrics,'size',2.5);
    const success={ok:true}, failure={ok:false};
    const run = withMetrics<[ {ok: boolean} ], {ok: boolean}>(metrics,'compile',r=>r.ok,identity);
    assert.equal(await run(success),success); assert.equal(await run(failure),failure);
    const error = new Error('broken'); await assert.rejects(withMetrics(metrics,'compile',()=>true,async()=>{throw error})(),e=>e===error);
    assert.deepEqual(snapshot(),{counterValues:new Map([['calls',5],['compile',3],['compile.failure',2]]),recordedValues:new Map([['size',[1.5,2.5]]])});
    const old = snapshot(); record(metrics,'size',3); increment(metrics,'calls',-2);
    assert.deepEqual(old.recordedValues.get('size'),[1.5,2.5]);assert.equal(old.counterValues.get('calls'),5);
    // Deliberately mutate returned snapshots to verify isolation despite the read-only API.
    assert.ok(old.counterValues instanceof Map); old.counterValues.set('calls',-1);
    const samples = old.recordedValues.get('size'); assert.ok(Array.isArray(samples)); samples.push(99);
    assert.equal(snapshot().counterValues.get('calls'),3);assert.deepEqual(snapshot().recordedValues.get('size'),[1.5,2.5,3]);
});

test('interleaved async operations share counters, including decrement; prototype-like names safe', async () => {
    const {metrics,snapshot}=newInMemoryMetrics();
    await Promise.all(Array.from({length:4},async()=>{for(let i=0;i<500;i++){increment(metrics,'parallel');await Promise.resolve();increment(metrics,'active',1);await Promise.resolve();increment(metrics,'active',-1);}}));
    increment(metrics,'__proto__',2);record(metrics,'constructor',5);
    assert.equal(snapshot().counterValues.get('parallel'),2000);assert.equal(snapshot().counterValues.get('active'),0);
    assert.equal(snapshot().counterValues.get('__proto__'),2);assert.deepEqual(snapshot().recordedValues.get('constructor'),[5]);
});

test('disabled metrics and profiling return original operation without classifying or reading clock', async () => {
    assert.equal(withMetrics(noMetrics,'ignored',fail,identity),identity);
    assert.equal(withProfiling({currentTime:fail,monotonicNanoseconds:fail},noProfiling,'ignored',identity),identity);
    increment(noMetrics,'ignored',10);record(noMetrics,'ignored',5);
});

test('profiling observes settled asynchronous success and failure with monotonic time', async () => {
    const {profiling,snapshot}=newInMemoryProfiling();
    const clock=fakeClock([100,145,200,250]);
    const result={value:6};assert.equal(await withProfiling(clock,profiling,'add',identity)(result),result);
    const error=Error('broken');await assert.rejects(withProfiling(clock,profiling,'exception',async()=>{await Promise.resolve();throw error})(),e=>e===error);
    assert.deepEqual(snapshot(),new Map([['add',[45]],['exception',[50]]]));
    const {write,read}=newMemoryOutput();
    await withProfiling(fakeClock([10,17]),profileToOutput(write),'render',noop)();
    assert.equal(read(),'render took 7 ns\n');
    assert.equal(profileToMetrics(noMetrics),noProfiling);
});

test('synchronous profiling preserves values, exceptions and the disabled fast path', () => {
    const {profiling,snapshot}=newInMemoryProfiling();
    const clock=fakeClock([10,15,20,29]);
    const result={value:6},operation=(v:typeof result)=>v;
    assert.equal(withSyncProfiling(clock,profiling,'value',operation)(result),result);
    const error=Error('broken');
    assert.throws(withSyncProfiling(clock,profiling,'error',()=>{throw error}),e=>e===error);
    assert.deepEqual(snapshot(),new Map([['value',[5]],['error',[9]]]));
    assert.equal(withSyncProfiling({currentTime:fail,monotonicNanoseconds:fail},noProfiling,'disabled',operation),operation);
});

test('summaries use cumulative durations in milliseconds, deterministic ties and empty samples', async () => {
    assert.equal(summariseSamples([]),undefined);
    assert.deepEqual(summariseSamples([3,1,5]),{sampleCount:3,sampleTotal:9,sampleMinimum:1,sampleMaximum:5});
    const {profiling,snapshot}=newInMemoryProfiling();
    const clock=fakeClock([0,20000000,30000000,40000000,50000000,55000000]);
    await withProfiling(clock,profiling,'compile',noop)();await withProfiling(clock,profiling,'compile',noop)();await withProfiling(clock,profiling,'test',noop)();
    assert.deepEqual(snapshot(),new Map([['compile',[20000000,10000000]],['test',[5000000]]]));
    const rows=formatProfileSummary(snapshot()).trim().split('\n').slice(2).map(row=>row.trim().split(/\s+/));
    assert.deepEqual(rows,[['compile','2','30.000','15.000','10.000','20.000'],['test','1','5.000','5.000','5.000','5.000']]);
    assert.match(formatProfileSummary(new Map()),/Operation/);
    assert.deepEqual(formatMetrics({counterValues:new Map([['z',1],['a',2]]),recordedValues:new Map([['size',[1,2]]])}),'Metrics:\n  a: 2\n  z: 1\n  size: [1,2]\n');
});

test('execution context scopes output without altering shared metrics, profile, or root', async () => {
    const root = newMemoryOutput(), module = newMemoryOutput(), {metrics,snapshot}=newInMemoryMetrics(), {profiling,snapshot:profiles}=newInMemoryProfiling();
    const context: ExecutionContext={...defaultExecutionContext(root.write),debugging:s=>s==='scripts',metrics:s=>s==='scripts'?metrics:noMetrics,profiling:s=>s==='scripts'?profiling:noProfiling,clock:fakeClock([5,9])};
    logMessage(context,'root before');
    const child=withOutput(context,module.write);
    debugMessage(child,'scripts',()=> 'module');debugMessage(child,'zip',fail);
    const run=withProfiling(child.clock,child.profiling('scripts'),'script',withMetrics(child.metrics('scripts'),'script',(n: number)=>n>0,withDebugLogging(child.debugging,child.output,'scripts',(n: number)=>'input '+n,n=>'result '+n,async n=>{logMessage(child,'script output');increment(child.metrics('scripts'),'shared');return n+1;})));
    assert.equal(await run(3),4); logMessage(context,'root after');
    assert.equal(root.read(),'root before\nroot after\n');
    assert.equal(module.read(),'[scripts] module\n[scripts] input 3\nscript output\n[scripts] result 4\n');
    assert.deepEqual(snapshot().counterValues,new Map([['script',1],['shared',1]]));assert.deepEqual(profiles(),new Map([['script',[4]]]));
});
