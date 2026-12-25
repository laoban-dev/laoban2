import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
// Haskell ConcurrencySpec: controlled gates, no timing-based ordering claims.
import {test} from 'node:test';
import assert from 'node:assert/strict';
const {buildGraph}=require('@laoban/graph');

const {runDag,createWorkQueue,validWorkerCount}=require('../src/index');

const graph=(nodes,edges=[])=>buildGraph(nodes.map(k=>[k,k]),edges.map(([a,b])=>[a,b,true])).value;
const done=(result='success')=>({disposition:result==='hard'?'block':'release',result});
const gate=()=>{let resolve;const promise=new Promise(r=>resolve=r);return {promise,resolve};};
const options={timeout:5000};
test('queue FIFO, pending pull waits, close drains and wakes waiters',async()=>{
    const q=createWorkQueue();q.add('a');q.add('b');assert.equal(await q.take(),'a');assert.equal(await q.take(),'b');
    const pending=q.take();let settled=false;pending.then(()=>settled=true);await Promise.resolve();assert.equal(settled,false);
    q.add('c');assert.equal(await pending,'c');const a=q.take(),b=q.take();q.close();q.close();
    assert.equal(await a,undefined);assert.equal(await b,undefined);assert.throws(()=>q.add('d'));
    const other=createWorkQueue();other.add('x');other.close();assert.equal(await other.take(),'x');assert.equal(await other.take(),undefined);
});
test('separate work queues keep buffered values, pending pulls and closure independent',options,async()=>{
    const first=createWorkQueue(),second=createWorkQueue();
    const a=first.take(),b=second.take();first.add('a');second.add('b');
    assert.equal(await a,'a');assert.equal(await b,'b');
    first.close();assert.equal(await first.take(),undefined);
    second.add('c');assert.equal(await second.take(),'c');second.close();
});
test('empty DAG no visitors, invalid count and cyclic graph rejected before visiting',async()=>{
    for(const count of [0,-1,1.5,NaN,Infinity,Number.MAX_SAFE_INTEGER+1]){assert.equal(validWorkerCount(count),false);await assert.rejects(runDag(graph(['a']),{workers:count},async()=>{throw Error('must not run')}),/Worker count/);}
    assert.equal((await runDag(graph([]),{workers:9},async()=>{throw Error('must not run')})).size,0);
    await assert.rejects(runDag(graph(['a','b'],[['a','b'],['b','a']]),{workers:2},async()=>{throw Error('must not run')}),/cycl|ordering/i);
});
test('no generational barrier: B-C-D finishes while independent A remains running',options,async()=>{
    const slow=gate(),finished=gate(),seen=[];
    const p=runDag(graph(['a','b','c','d'],[['c','b'],['d','c']]),{workers:2},async k=>{
        seen.push(k);if(k==='a')await slow.promise;if(k==='d')finished.resolve();return done();
    });
    try{await finished.promise;assert.deepEqual(seen,['a','b','c','d']);}finally{slow.resolve();}
    assert.equal((await p).size,4);
});
test('bounded concurrency, every key exactly once, empty queue while tasks run is not termination',options,async()=>{
    const release=gate(),both=gate(),seen=[];let active=0,peak=0;
    const p=runDag(graph(['a','b','c','d','e'],[['e','a'],['e','b']]),{workers:2},async k=>{
        seen.push(k);active++;peak=Math.max(peak,active);if(active===2)both.resolve();
        await release.promise;active--;return done();
    });
    try{await both.promise;assert.equal(seen.length,2);}finally{release.resolve();}
    assert.equal((await p).size,5);assert.equal(peak,2);assert.equal(new Set(seen).size,5);
});
test('simultaneous prerequisite completions: all nine success/soft/hard pairs, 30 repetitions each',options,async()=>{
    for(let repeat=0;repeat<30;repeat++)for(const a of ['success','soft','hard'])for(const b of ['success','soft','hard']){
        const release=gate(),both=gate(),seen=[];
        const p=runDag(graph(['a','b','c','d','e'],[['c','a'],['c','b'],['d','c']]),{workers:2},async k=>{
            seen.push(k);if(k==='a'||k==='b'){if(seen.includes('a')&&seen.includes('b'))both.resolve();await release.promise;}
            return done(k==='a'?a:k==='b'?b:'success');
        });
        try{await both.promise;}finally{release.resolve();}
        const states=await p,blocked=a==='hard'||b==='hard';
        assert.equal(states.get('c').kind,blocked?'blocked':'completed');assert.equal(states.get('d').kind,blocked?'blocked':'completed');
        assert.equal(states.get('e').kind,'completed');assert.equal(new Set(seen).size,seen.length);assert.equal(seen.length,blocked?3:5);
    }
});
test('hard failure does not wait for other prerequisite to block descendants; independent work continues',options,async()=>{
    const slow=gate(),unrelated=gate(),started=gate(),seen=[];
    const p=runDag(graph(['a','b','c','d','e'],[['c','a'],['c','b'],['d','c']]),{workers:2},async k=>{
        seen.push(k);if(k==='b'){started.resolve();await slow.promise;}if(k==='a'){await started.promise;return done('hard');}if(k==='e')unrelated.resolve();return done();
    });
    try{await unrelated.promise;assert.ok(!seen.includes('c')&&!seen.includes('d'));}finally{slow.resolve();}
    const states=await p;assert.equal(states.get('c').kind,'blocked');assert.equal(states.get('d').kind,'blocked');
});
test('unexpected visitor rejection stops claims, aborts and joins cooperative peers before rejecting',options,async()=>{
    const started=gate(),clean=gate(),seen=[];const problem=Error('unexpected');
    const p=runDag(graph(['a','b','c']),{workers:2},async(k,_,signal)=>{
        seen.push(k);if(k==='a'){await started.promise;throw problem;}
        started.resolve();await new Promise(resolve=>signal.addEventListener('abort',resolve,{once:true}));await clean.promise;return done();
    });
    const rejected=assert.rejects(p,e=>e===problem);
    await started.promise;await Promise.resolve();await Promise.resolve();assert.deepEqual(seen,['a','b']);clean.resolve();await rejected;
});
test('caller abort wakes waiting workers and joins running work; no additional claims',options,async()=>{
    const controller=new AbortController(),started=gate(),clean=gate();let visited=0;
    const p=runDag(graph(['a','b'],[['b','a']]),{workers:2,signal:controller.signal},async(_,__,signal)=>{
        visited++;started.resolve();await new Promise(resolve=>signal.addEventListener('abort',resolve,{once:true}));await clean.promise;return done();
    });
    await started.promise;controller.abort(Error('caller aborted'));let rejected=false;
    const check=assert.rejects(p,/caller aborted/).then(()=>rejected=true);
    await Promise.resolve();assert.equal(rejected,false);clean.resolve();await check;assert.equal(visited,1);
});
test('runtime exclusivity: fork and join, delivered but unclaimed roots, and blocked branches',options,async()=>{
    for(const workers of [1,2,8]){
        const seen=new Map();
        await runDag(graph(['root','a','b','end'],[['a','root'],['b','root'],['end','a'],['end','b']]),{workers},async(k,_,signal,ctx)=>{
            seen.set(k,ctx.exclusive);return done();
        });
        assert.equal(seen.get('root'),true);assert.equal(seen.get('a'),false);assert.equal(seen.get('end'),true);
        if(workers>1)assert.equal(seen.get('b'),false);
    }
    const seen=new Map();
    await runDag(graph(['a','b','c'],[['b','a']]),{workers:1},async(k,_,signal,ctx)=>{seen.set(k,ctx.exclusive);return done(k==='a'?'hard':'ok');});
    assert.deepEqual([...seen],[['a',false],['c',true]]);
});
