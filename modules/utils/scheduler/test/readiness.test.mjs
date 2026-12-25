import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
// Haskell ReadinessSpec: independent transition oracle, all legal
// interleavings on three vertices, deterministic random DAGs and reduction.
import {test} from 'node:test';
import assert from 'node:assert/strict';
const {buildGraph}=require('@laoban/graph');

const {reduceAcyclicGraph}=require('@laoban/topological-sort');

const {createReadiness}=require('../src/index');

const graph=(keys,edges)=>buildGraph(keys.map(k=>[k,k]),edges.map(([a,b])=>[a,b,true])).value;
const outcome=result=>({disposition:result==='hard'?'block':'release',result});
const values=['success','soft','hard'];
const terminal=s=>s.kind==='blocked'||s.kind==='completed';
test('Haskell readiness transition checks: claims, completions, blocked join, independent branch, counts and terminal results',()=>{
    const g=graph(['1','2','3','4','5'],[['3','1'],['3','2'],['4','3'],['5','2']]),r=createReadiness(g);
    assert.deepEqual(r.roots,['1','2']);assert.equal(r.unfinishedCount,5);
    for(const f of [()=>r.claim('99'),()=>r.complete('99',outcome('success')),()=>r.claim('3'),()=>r.complete('1',outcome('success'))])assert.throws(f);
    r.claim('1');assert.throws(()=>r.claim('1'));
    assert.deepEqual(r.complete('1',outcome('hard')),[]);
    assert.equal(r.unfinishedCount,2);assert.equal(r.snapshot().get('3').kind,'blocked');assert.equal(r.snapshot().get('4').kind,'blocked');
    for(const f of [()=>r.complete('1',outcome('success')),()=>r.claim('3'),()=>r.complete('3',outcome('success'))])assert.throws(f);
    r.claim('2');assert.deepEqual(r.complete('2',outcome('soft')),['5']);r.claim('5');assert.deepEqual(r.complete('5',outcome('success')),[]);
    assert.equal(r.finished,true);assert.deepEqual([...r.terminalStates().values()],[{kind:'completed',result:'hard'},{kind:'completed',result:'soft'},{kind:'blocked'},{kind:'blocked'},{kind:'completed',result:'success'}]);
    assert.equal(createReadiness(graph([],[])).finished,true);
    assert.throws(()=>createReadiness(graph(['a','b'],[['a','b'],['b','a']])),/cycl|ordering/i);
});
test('two readiness factories over the same graph maintain independent state and live counts',()=>{
    const g=graph(['a','b'],[['b','a']]),first=createReadiness(g),second=createReadiness(g);
    first.claim('a');assert.deepEqual(first.complete('a',outcome('success')),['b']);
    assert.equal(first.unfinishedCount,1);assert.equal(first.snapshot().get('b').kind,'ready');
    assert.equal(second.unfinishedCount,2);assert.equal(second.snapshot().get('a').kind,'ready');
    assert.deepEqual(second.snapshot().get('b'),{kind:'waiting',remaining:1});
    first.claim('b');first.complete('b',outcome('success'));
    assert.equal(first.finished,true);assert.equal(second.finished,false);
});
function check(keys,edges,policy,r){
    const states=r.snapshot();
    const hard=keys.filter(k=>states.get(k).kind==='completed'&&states.get(k).result==='hard');
    const blocked=new Set(hard);
    for(let i=0;i<keys.length;i++)for(const [a,b] of edges)if(blocked.has(b))blocked.add(a);
    for(const k of hard)blocked.delete(k);
    assert.deepEqual(keys.filter(k=>states.get(k).kind==='blocked'),keys.filter(k=>blocked.has(k)));
    assert.equal(r.unfinishedCount,keys.filter(k=>!terminal(states.get(k))).length);
    for(const k of keys){
        const s=states.get(k),outstanding=edges.filter(([a,b])=>a===k&&(states.get(b).kind!=='completed'||states.get(b).result==='hard')).length;
        if(s.kind==='waiting'){assert.ok(outstanding>0);assert.equal(s.remaining,outstanding);}
        else if(s.kind!=='blocked'){assert.equal(outstanding,0);if(s.kind==='completed')assert.equal(s.result,policy.get(k));}
    }
}
const choices=r=>[...r.snapshot()].flatMap(([k,s])=>s.kind==='ready'?[[k,'claim']]:s.kind==='running'?[[k,'finish']]:[]);
function act(r,policy,[k,op]){if(op==='claim')r.claim(k);else r.complete(k,outcome(policy.get(k)));}
test('all ordered three-vertex DAGs, 27 failure assignments and every legal claim/completion interleaving',()=>{
    const keys=['a','b','c'],pairs=[['b','a'],['c','a'],['c','b']];let terminals=0;
    for(let mask=0;mask<8;mask++)for(let code=0;code<27;code++){
        const edges=pairs.filter((_,i)=>mask&(1<<i)),g=graph(keys,edges),policy=new Map(keys.map((k,i)=>[k,values[Math.floor(code/3**i)%3]]));
        const visit=events=>{
            const r=createReadiness(g);for(const e of events)act(r,policy,e);
            check(keys,edges,policy,r);
            if(r.finished){terminals++;return;}
            const next=choices(r);assert.ok(next.length);
            for(const e of next)visit([...events,e]);
        };
        visit([]);
    }
    assert.ok(terminals>1000);
});
test('750 seeded random DAGs: counters and blocking reference model, final states invariant under reduction',()=>{
    let seed=0x5eed;const random=n=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed%n;};
    for(let i=0;i<750;i++){
        const keys=Array.from({length:random(10)},(_,i)=>String(i)),edges=keys.flatMap((a,i)=>keys.slice(0,i).flatMap(b=>random(3)===0?[[a,b]]:[]));
        const g=graph(keys,edges),policy=new Map(keys.map(k=>[k,values[random(3)]]));
        const run=(g,relation)=>{
            const r=createReadiness(g);
            while(!r.finished){check(keys,relation,policy,r);const next=choices(r);assert.ok(next.length);act(r,policy,next[random(next.length)]);}
            check(keys,relation,policy,r);return r.terminalStates();
        };
        const reduced=reduceAcyclicGraph(g).value;
        const relation=[...reduced.outgoing].flatMap(([a,bs])=>[...bs.keys()].map(b=>[a,b]));
        assert.deepEqual(run(g,edges),run(reduced,relation));
    }
});
