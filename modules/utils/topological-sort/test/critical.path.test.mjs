import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
const {buildGraph}=require('@laoban/graph');
const {weightedCriticalPath}=require('../src');
const graph=(names,edges)=>buildGraph(names.map(n=>[n,n]),edges.map(([a,b])=>[a,b,true])).value;
const weights=entries=>new Map(entries.map(([k,w])=>[k,BigInt(w)]));
test('weighted critical path respects prerequisites, forks, joins, independent work and redundant edges',()=>{
    const g=graph(['a','b','c','d','island'],[['b','a'],['c','a'],['d','b'],['d','c'],['d','a']]);
    const w=weights([['a',2],['b',7],['c',5],['d',3],['island',10]]);
    assert.deepEqual(weightedCriticalPath(g,w).value,{path:['a','b','d'],duration:12n});
    const without=graph(['a','b','c','d','island'],[['b','a'],['c','a'],['d','b'],['d','c']]);
    assert.deepEqual(weightedCriticalPath(without,w),weightedCriticalPath(g,w));
    w.set('island',13n);
    assert.deepEqual(weightedCriticalPath(g,w).value,{path:['island'],duration:13n});
});
test('cycles, self-links, missing or negative weights fail; zero and huge durations stay exact',()=>{
    assert.match(weightedCriticalPath(graph(['a','b'],[['a','b'],['b','a']]),weights([['a',1],['b',1]])).errors.join(' '),/circular/);
    assert.match(weightedCriticalPath(graph(['a'],[['a','a']]),weights([['a',1]])).errors.join(' '),/circular/);
    assert.ok(weightedCriticalPath(graph(['a'],[]),new Map()).errors);
    assert.ok(weightedCriticalPath(graph(['a'],[]),weights([['a',-1]])).errors);
    assert.deepEqual(weightedCriticalPath(graph([],[]),new Map()).value,{path:[],duration:0n});
    const g=graph(['b','a'],[['b','a']]);
    assert.deepEqual(weightedCriticalPath(g,weights([['a',0],['b',0]])).value,{path:['a','b'],duration:0n});
    assert.equal(weightedCriticalPath(g,weights([['a',Number.MAX_SAFE_INTEGER],['b',Number.MAX_SAFE_INTEGER]])).value.duration,2n*BigInt(Number.MAX_SAFE_INTEGER));
});
test('exhaustive four-node DAGs agree with brute-force enumeration; order, scaling and monotonicity laws',()=>{
    const names=['a','b','c','d'],possible=[];
    for(let i=0;i<names.length;i++)for(let j=0;j<i;j++)possible.push([names[i],names[j]]);
    for(let mask=0;mask<1<<possible.length;mask++){
        const edges=possible.filter((_,i)=>mask&(1<<i)),g=graph(names,edges);
        for(const values of [[0,0,0,0],[1,4,2,3],[5,1,2,1],[2,2,2,2]]){
            const w=weights(names.map((n,i)=>[n,values[i]]));
            const all=(n)=>[w.get(n),...(edges.filter(([a])=>a===n).flatMap(([,d])=>all(d).map(x=>x+w.get(n))))];
            const expected=names.flatMap(all).reduce((a,b)=>a>b?a:b,0n);
            const result=weightedCriticalPath(g,w).value;
            assert.equal(result.duration,expected);
            assert.equal(result.path.reduce((a,n)=>a+w.get(n),0n),expected);
            for(let i=1;i<result.path.length;i++)assert.ok(edges.some(([a,b])=>a===result.path[i]&&b===result.path[i-1]));
            assert.deepEqual(weightedCriticalPath(graph([...names].reverse(),[...edges].reverse()),new Map([...w].reverse())).value,result);
            assert.equal(weightedCriticalPath(g,new Map([...w].map(([n,v])=>[n,v*3n]))).value.duration,expected*3n);
            const larger=new Map(w);larger.set('b',w.get('b')+1n);
            const after=weightedCriticalPath(g,larger).value.duration;
            assert.ok(after>=expected&&after<=expected+1n);
        }
    }
});
