import * as nodePaths from 'node:path';
const testPaths={...nodePaths,windowsIsAbsolute:nodePaths.win32.isAbsolute};
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {join} from 'node:path'
const {dependenciesOf,dependantsOf,dependencyClosure,dependantClosure,graphEdges}=require('@laoban/graph');
const {parseModule,ownedModules,buildModuleGraph,modulesForProject,moduleLocation,workspaceModuleGraph}=require('../src/index');
const {valueOrThrow}=require('@laoban/errors');
const ok=valueOrThrow
const owned=(key,file,name,fields={})=>ownedModules(key,{name:'same-project-name',description:null,directory:join('workspace',key)},[ok(parseModule(file,{name,...fields}))])[0]
const members=()=>[owned('left','a/module.laoban.yaml','a',{links:['b','b'],devLinks:['b','c']}),owned('right','module.laoban.yaml','b',{peerLinks:['c']}),owned('right','c/module.laoban.yaml','c'),owned('left','isolated/module.laoban.yaml','isolated')]
test('Haskell owned module graph: membership, all labels, isolated and root modules, cross-project closure',()=>{
    const nodes=members(), graph=ok(buildModuleGraph(testPaths,nodes))
    assert.deepEqual(ok(buildModuleGraph(testPaths,[])).nodes,new Map())
    assert.deepEqual(ok(buildModuleGraph(testPaths,[...nodes].reverse())),graph)
    assert.equal(graph.nodes.get('a'),nodes[0])
    assert.deepEqual(dependenciesOf(graph,'a'),new Map([['b',new Set(['links','devLinks'])],['c',new Set(['devLinks'])]]))
    assert.deepEqual(dependantsOf(graph,'c'),new Map([['a',new Set(['devLinks'])],['b',new Set(['peerLinks'])]]))
    assert.deepEqual([...modulesForProject('right',graph).keys()],['b','c'])
    assert.deepEqual(dependencyClosure(graph,['a']),new Set(['a','b','c']))
    assert.deepEqual(dependantClosure(graph,['c']),new Set(['a','b','c']))
    assert.deepEqual(dependenciesOf(graph,'isolated'),new Map())
    assert.equal(moduleLocation(testPaths,nodes[1]),join('workspace','right','module.laoban.yaml'))
})
test('Haskell domain diagnostics accumulate duplicate names and distinct missing targets, with every declaration and label',()=>{
    const nodes=members(),local=owned('left','another/module.laoban.yaml','a'),cross=owned('right','another/module.laoban.yaml','a')
    const unknown=owned('right','broken/module.laoban.yaml','broken',{links:['missing'],peerLinks:['missing','also-missing']})
    const result=buildModuleGraph(testPaths,[...nodes,local,cross,unknown])
    assert.equal(result.errors.length,3)
    const message=result.errors.join('\n')
    for(const fragment of ['Duplicate module name "a"',moduleLocation(testPaths,nodes[0]),moduleLocation(testPaths,local),moduleLocation(testPaths,cross),'Unknown dependency "missing"','Unknown dependency "also-missing"','module "broken"',moduleLocation(testPaths,unknown),'links, peerLinks'])assert.ok(message.includes(fragment),fragment)
    assert.deepEqual([...ok(buildModuleGraph(testPaths,[local])).nodes.keys()],[...ok(buildModuleGraph(testPaths,[cross])).nodes.keys()])
    assert.deepEqual(buildModuleGraph(testPaths,[...nodes,local,cross,unknown]),buildModuleGraph(testPaths,[unknown,cross,local,...nodes]))
})
test('self-link stays ordinary graph knowledge; workspace graph does not mutate original declarations',()=>{
    const self=owned('left','self/module.laoban.yaml','self',{devLinks:['self']})
    assert.deepEqual(graphEdges(ok(buildModuleGraph(testPaths,[self]))),[['self','self',new Set(['devLinks'])]])
    const nodes=members().filter(node=>node.projectKey==='right')
    const project={definition:{identity:nodes[0].project,references:[]},componentDefinitions:new Map(),modules:nodes.map(node=>node.module)}
    assert.deepEqual([...ok(workspaceModuleGraph(testPaths,project)).nodes.keys()],['b','c'])
    assert.deepEqual(project.modules[0].authored.peerLinks,['c'])
})

test('scoped npm names and dependency links remain exact graph identities',()=>{
    const errors=owned('left','errors/module.laoban.yaml','@laoban/errors')
    const cli=owned('left','cli/module.laoban.yaml','@laoban/cli',{links:['@laoban/errors']})
    const graph=ok(buildModuleGraph(testPaths,[errors,cli]))
    assert.deepEqual(dependencyClosure(graph,['@laoban/cli']),new Set(['@laoban/cli','@laoban/errors']))
    assert.deepEqual(graphEdges(graph),[['@laoban/cli','@laoban/errors',new Set(['links'])]])
})
