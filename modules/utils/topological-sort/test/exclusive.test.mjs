import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
// Haskell DagSpec: natural exclusivity means comparability, not a one-node
// generation. Independent pairwise reachability oracle.
import {test} from 'node:test';
import assert from 'node:assert/strict';
const {valueOrThrow:ok}=require('@laoban/errors');

const {buildGraph,dependencyClosure}=require('@laoban/graph');

const {exclusiveVertices,reduceAcyclicGraph}=require('../src/index');

const graph=(names,edges)=>ok(buildGraph(names.map(n=>[n,n]),edges.map(([a,b])=>[a,b,true])));
const sorted=set=>[...set].sort();
test('Haskell natural exclusivity: one-node generation is insufficient, reduction invariant, empty and isolated',()=>{
    const g=graph(['a','b','c','d','e'],[['c','a'],['d','b'],['d','c'],['e','d']]);
    assert.deepEqual(sorted(ok(exclusiveVertices(g))),['d','e']);
    assert.deepEqual(sorted(ok(exclusiveVertices(ok(reduceAcyclicGraph(g))))),['d','e']);
    assert.deepEqual(sorted(ok(exclusiveVertices(graph([],[])))),[]);
    assert.deepEqual(sorted(ok(exclusiveVertices(graph(['a'],[])))),['a']);
    assert.deepEqual(sorted(ok(exclusiveVertices(graph(['a','b'],[])))),[]);
    assert.ok(exclusiveVertices(graph(['a','b'],[['a','b'],['b','a']])).errors);
});
test('all 1024 five-node DAGs: frontier scan equals independent pairwise reachability oracle',()=>{
    const names=['a','b','c','d','e'],pairs=names.flatMap((n,i)=>names.slice(0,i).map(m=>[n,m]));
    for(let mask=0;mask<1<<pairs.length;mask++){
        const g=graph(names,pairs.filter((_,i)=>mask&(1<<i)));
        const closure=new Map(names.map(n=>[n,dependencyClosure(g,[n])]));
        const expected=names.filter(n=>names.every(m=>closure.get(n).has(m)||closure.get(m).has(n)));
        assert.deepEqual(sorted(ok(exclusiveVertices(g))),expected);
        assert.deepEqual(sorted(ok(exclusiveVertices(ok(reduceAcyclicGraph(g))))),expected);
    }
});
