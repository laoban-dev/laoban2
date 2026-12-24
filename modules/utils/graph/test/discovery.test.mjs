import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
import {test} from 'node:test'
import assert from 'node:assert/strict'
const {discoverAll,dependencyOrder,traverseFragments,renderTree}=require('../src/index');
const {valueOrThrow:ok}=require('@laoban/errors');
const setup=data=>{
    const reads=[]
    const source={fetch:async name=>{reads.push(name);return Object.hasOwn(data,name)?{value:data[name]}:{errors:['missing '+name]}},
        resolve:async (_declaring,reference)=>({value:reference.toLowerCase()}),references:node=>({value:node.parents??[]})}
    return {reads,source}
}
test('Haskell generic discovery: diamond, declared order, aliases, duplicate warnings and fetch once',async()=>{
    const {source,reads}=setup({root:{parents:['z','a','Z']},z:{parents:['shared']},a:{parents:['shared']},shared:{}})
    const result=await discoverAll(source,'root'),graph=ok(result)
    assert.deepEqual(reads,['root','z','shared','a'])
    assert.deepEqual(ok(dependencyOrder(graph)),['shared','z','a','root'])
    assert.equal(result.warnings.length,1);assert.match(result.warnings[0],/repeated reference Z/)
    assert.deepEqual(graph.fragments.get('root').references.map(e=>e.reference),['z','a','Z'])
    assert.match(renderTree(graph,n=>n),/shared \(shared\)/)
})
test('Haskell raw cycles remain inspectable, DAG order rejects them',async()=>{
    for(const data of [{root:{parents:['root']}},{root:{parents:['a']},a:{parents:['root']}}]){
        const {source,reads}=setup(data),graph=ok(await discoverAll(source,'root'))
        assert.equal(reads.length,Object.keys(data).length);assert.match(renderTree(graph,n=>n),/root \(cycle\)/)
        assert.match(dependencyOrder(graph).errors[0],/Dependency cycle/)
    }
})
test('Haskell independent validation accumulates warnings and errors; acquisition includes chain',async()=>{
    const {source}=setup({root:{parents:['a','b']},a:{},b:{}})
    const graph=ok(await discoverAll(source,'root'))
    const result=traverseFragments(graph,(n,v)=>n==='root'?{value:v,warnings:['root warning']}:{errors:[n+' bad'],warnings:[n+' warning']})
    assert.deepEqual(result,{errors:['a bad','b bad'],warnings:['root warning','a warning','b warning']})
    const missing=setup({root:{parents:['a']},a:{parents:['none']}})
    assert.match((await discoverAll(missing.source,'root')).errors[0],/root -> a -> none: missing none/)
})
