import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
import {test} from 'node:test'
import assert from 'node:assert/strict'
const {buildGraph,graphEdges,dependencyClosure,dependantClosure}=require('@laoban/graph');
const {cyclicComponents,reduceAcyclicGraph}=require('../src/index');
const ok=result=>{assert.ok('value' in result,JSON.stringify(result));return result.value}
const graph=(keys,edges)=>ok(buildGraph(keys.map(key=>[key,{name:key}]),edges))
test('Haskell transitive reduction removes redundant edges and retains original labels/payloads',()=>{
    const original=graph(['app','lib','base','isolated'],[['app','base','devLinks'],['app','lib','links'],['lib','base','peerLinks']])
    const reduced=ok(reduceAcyclicGraph(original))
    assert.deepEqual(graphEdges(reduced),[['app','lib','links'],['lib','base','peerLinks']])
    for(const key of original.nodes.keys()){
        assert.equal(reduced.nodes.get(key),original.nodes.get(key))
        assert.deepEqual(dependencyClosure(reduced,[key]),dependencyClosure(original,[key]))
        assert.deepEqual(dependantClosure(reduced,[key]),dependantClosure(original,[key]))
    }
    assert.deepEqual(graphEdges(original),[['app','base','devLinks'],['app','lib','links'],['lib','base','peerLinks']])
    assert.deepEqual(ok(reduceAcyclicGraph(reduced)),reduced)
    assert.deepEqual(ok(reduceAcyclicGraph(graph([],[]))).nodes,new Map())
})
test('diagnostic SCCs distinguish blocked vertices, self loops and independent groups; cycles preserve whole graph',()=>{
    const original=graph(['a','b','blocked','self','lib','base','other'],[['a','b','ab'],['b','a','ba'],['blocked','a','edge'],['self','self','self'],['lib','base','lb'],['other','lib','ol'],['other','base','ob']])
    assert.deepEqual(cyclicComponents(original),[['a','b'],['self']])
    const reduced=reduceAcyclicGraph(original)
    assert.equal(reduced.value,original)
    assert.deepEqual(reduced.warnings,['Transitive reduction skipped: graph contains cycles'])
    assert.equal(cyclicComponents(graph(['single'],[])).length,0)
})
test('SCC inspection returns every cyclic group rather than the sort-error display limit',()=>{
    const keys=Array.from({length:125},(_,i)=>'m'+String(i).padStart(3,'0'))
    assert.deepEqual(cyclicComponents(graph(keys,keys.map(key=>[key,key,true]))),keys.map(key=>[key]))
})
test('algebraic exhaustive four-node DAG reduction: reachability, minimality, label preservation, idempotence and input-order independence',()=>{
    const keys=['a','b','c','d']
    const possible=keys.flatMap((source,i)=>keys.slice(0,i).map(target=>[source,target,source+target]))
    for(let mask=0;mask<2**possible.length;mask++){
        const edges=possible.filter((_,i)=>mask&(1<<i))
        const original=graph(keys,edges), reduced=ok(reduceAcyclicGraph(original))
        assert.deepEqual(graphEdges(ok(reduceAcyclicGraph(graph([...keys].reverse(),[...edges].reverse())))),graphEdges(reduced))
        assert.deepEqual(ok(reduceAcyclicGraph(reduced)),reduced)
        for(const k of keys)assert.deepEqual(dependencyClosure(reduced,[k]),dependencyClosure(original,[k]))
        for(const edge of graphEdges(reduced)){
            assert.ok(edges.some(e=>e[0]===edge[0]&&e[1]===edge[1]&&e[2]===edge[2]))
            const without=graph(keys,graphEdges(reduced).filter(e=>!(e[0]===edge[0]&&e[1]===edge[1])))
            assert.ok(!dependencyClosure(without,[edge[0]]).has(edge[1]),'every retained edge must be necessary')
        }
    }
})
