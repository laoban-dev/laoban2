import {createRequire} from 'node:module';
import {test} from 'node:test';
import assert from 'node:assert/strict';
const require=createRequire(import.meta.url);
const {runWithObservability}=require('../src/observability');
const {increment,newMemoryOutput,withProfiling}=require('@laoban/observability');

test('per-invocation observers are isolated, including concurrent invocations',async()=>{
    const a=newMemoryOutput(),b=newMemoryOutput();
    const run=(output,name)=>runWithObservability({metrics:true},output.write,async ctx=>{
        await Promise.resolve();increment(ctx.metrics('files'),name);return name;
    });
    assert.deepEqual(await Promise.all([run(a,'a'),run(b,'b')]),['a','b']);
    assert.equal(a.read(),'Metrics:\n  a: 1\n');assert.equal(b.read(),'Metrics:\n  b: 1\n');
});

test('reporting occurs after a failing operation and the original failure propagates',async()=>{
    const output=newMemoryOutput(), error=Error('operation failed'), times=[10,15];
    const clock={currentTime:()=>new Date(0),monotonicNanoseconds:()=>times.shift()};
    await assert.rejects(runWithObservability({metrics:true,profile:true},output.write,async ctx=>{
        increment(ctx.metrics('zip'),'zip');
        await withProfiling(ctx.clock,ctx.profiling('zip'),'zip.total',async()=>{throw error})();
    },clock),e=>e===error);
    assert.match(output.read(),/Metrics:\n  zip: 1\nProfile \(ms\):/);assert.match(output.read(),/zip.total/);
});
