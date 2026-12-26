import {valueOrThrow as ok} from '@laoban/errors';
import type {GraphEdge} from '../src/index';
import {buildGraph,buildGraphWith,graphFromDependencies,graphEdges,dependenciesOf,dependantsOf,reverseGraph,dependencyClosure,dependantClosure,graphKeyTypeclass} from '../src/index';
import {test} from 'node:test'
import assert from 'node:assert/strict'

const vertices: readonly (readonly [string, {name?: string}])[] = [['c',{name:'C'}],['a',{name:'A'}],['b',{name:'B'}],['isolated',{name:'I'}]]
const edges: readonly GraphEdge<string,string>[] = [['b','c','bc'],['a','b','ab'],['a','c','ac']]
test('Haskell graph construction: sorted identities, labelled forward/reverse indexes, isolated versus missing',()=>{
    const graph=ok(buildGraph(vertices,edges))
    assert.deepEqual([...graph.nodes.keys()],['a','b','c','isolated'])
    assert.equal(graph.nodes.get('a'),vertices[1]![1])
    assert.deepEqual(graphEdges(graph),[['a','b','ab'],['a','c','ac'],['b','c','bc']])
    assert.deepEqual(dependenciesOf(graph,'a'),new Map([['b','ab'],['c','ac']]))
    assert.deepEqual(dependantsOf(graph,'c'),new Map([['a','ac'],['b','bc']]))
    assert.deepEqual(dependenciesOf(graph,'isolated'),new Map())
    assert.equal(dependenciesOf(graph,'missing'),undefined)
    assert.deepEqual(dependantsOf(graph,'isolated'),new Map())
    assert.deepEqual(ok(buildGraph([...vertices].reverse(),[...edges].reverse())),graph)
    assert.deepEqual(graphKeyTypeclass(graph).children('a'),['b','c'])
})
test('Haskell graph accumulates duplicate vertices, duplicate edges and absent endpoints; explicit label combination',()=>{
    const result=buildGraph([...vertices,['a',{}]],[...edges,['a','b','more'],['x','y','bad'],['z','c','bad']])
    assert.deepEqual(result, {errors: [
        'Duplicate vertex: "a"',
        'Duplicate edge: ["a","b"]',
        'Missing source vertex "x" for edge ["x","y"]',
        'Missing target vertex "y" for edge ["x","y"]',
        'Missing source vertex "z" for edge ["z","c"]'
    ]})
    const combined=ok(buildGraphWith((a,b)=>a+'+'+b,vertices,[...edges,['a','b','more'],['a','b','last']]))
    assert.equal(dependenciesOf(combined,'a')!.get('b'),'ab+more+last')
    assert.equal(dependantsOf(combined,'b')!.get('a'),'ab+more+last')
    assert.ok('errors' in buildGraphWith(()=>{throw Error('must not combine invalid graph')},[['a',1],['a',1]],[['a','a',1],['a','a',2]]))
})
test('Haskell graph reverse involution and reflexive closures reuse traversal; cycles terminate',()=>{
    const graph=ok(buildGraph(vertices,[...edges,['c','a','ca'],['isolated','isolated','self']]))
    assert.deepEqual(reverseGraph(reverseGraph(graph)),graph)
    assert.deepEqual(graphEdges(reverseGraph(graph)),[['a','c','ca'],['b','a','ab'],['c','a','ac'],['c','b','bc'],['isolated','isolated','self']])
    assert.deepEqual(dependencyClosure(graph,['a']),new Set(['a','b','c']))
    assert.deepEqual(dependantClosure(graph,['a']),new Set(['a','b','c']))
    assert.deepEqual(dependencyClosure(graph,['isolated']),new Set(['isolated']))
    assert.deepEqual(dependencyClosure(graph,[]),new Set())
    assert.equal(dependantClosure(graph,['missing']),undefined)
    assert.deepEqual(ok(buildGraph([],[])).nodes,new Map())
})
test('domain typeclass preserves original payloads and labels, including prototype-like and falsy keys/labels',()=>{
    const members=[{name:'__proto__',deps:new Map([['constructor',undefined]])},{name:'constructor',deps:new Map<string, undefined>()}]
    const graph=ok(graphFromDependencies(members,{dependencyKey:n=>n.name,dependencies:n=>n.deps}))
    assert.equal(graph.nodes.get('__proto__'),members[0])
    assert.ok(graph.outgoing.get('__proto__')!.has('constructor'))
    assert.deepEqual(buildGraph([['a',false]],[['a','a',undefined],['a','a',undefined]]), {errors: ['Duplicate edge: ["a","a"]']})
})
