import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
import {test} from 'node:test';
import assert from 'node:assert/strict';
const {memoryCli,memoryCommand,invokeMemoryAction}=require('@laoban/cli-transport');

const {registerCommands}=require('../src/commands');

const {runWithObservability}=require('../src/observability');

const {increment,newMemoryOutput,withProfiling}=require('@laoban/observability');


test('actual application command description and handler tested without Commander or filesystem',async()=>{
    const root=memoryCommand('laoban',{metrics:true,focus:'zip'}), calls=[], output=newMemoryOutput();
    registerCommands(memoryCli,root,{cwd:()=>'/cwd',output:output.write,error:()=>{},loadWorkspace:async()=>{throw Error('not knowledge')},configFiles:{},loadProject:async()=>{throw Error('must not load')},zip:async(ctx,directory)=>{
        calls.push(directory);assert.equal(ctx.metrics('files').enabled,false);increment(ctx.metrics('zip'),'demo');
    }});
    assert.deepEqual(root.children.map(c=>c.name),['zip','init','clean','config','admin','update','script','run','*']);
    assert.deepEqual(root.options.map(o=>o.flags),['--metrics','--profile','--debug','--focus <systems>']);
    const zip=root.children[0];assert.equal(zip.rejectExcess,true);assert.equal(zip.options[0].flags,'--directory <path>');
    assert.deepEqual(calls,[]);
    await invokeMemoryAction(zip,[],{directory:'/explicit'});await invokeMemoryAction(zip);
    assert.deepEqual(calls,['/explicit','/cwd']);
    assert.equal(output.read(),'Metrics:\n  demo: 1\nMetrics:\n  demo: 1\n');
});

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
