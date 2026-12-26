import type {FragmentSource} from '../src/index';
import {discoverAll,dependencyOrder,traverseFragments,renderTree} from '../src/index';
import {valueOrThrow as ok} from '@laoban/errors';
import {test} from 'node:test'
import assert from 'node:assert/strict'


interface TestFragment { parents?: string[] }
const setup=(data: Record<string, TestFragment>)=>{
    const reads: string[]=[]
    const source: FragmentSource<TestFragment>={fetch:async name=>{reads.push(name);return Object.hasOwn(data,name)?{value:data[name]!}:{errors:['missing '+name]}},
        resolve:async (_declaring,reference)=>({value:reference.toLowerCase()}),references:node=>({value:node.parents??[]})}
    return {reads,source}
}
test('Haskell generic discovery: diamond, declared order, aliases, duplicate warnings and fetch once',async()=>{
    const {source,reads}=setup({root:{parents:['z','a','Z']},z:{parents:['shared']},a:{parents:['shared']},shared:{}})
    const result=await discoverAll(source,'root'),graph=ok(result)
    assert.deepEqual(reads,['root','z','shared','a'])
    assert.deepEqual(ok(dependencyOrder(graph)),['shared','z','a','root'])
    assert.deepEqual(result.warnings,['root: repeated reference Z resolves to z'])
    assert.deepEqual(graph.fragments.get('root')!.references.map(e=>e.reference),['z','a','Z'])
    assert.equal(renderTree(graph,n=>n),'root\n├─ z\n│  └─ shared\n├─ a\n│  └─ shared (shared)\n└─ z (shared)\n')
})
test('Haskell raw cycles remain inspectable, DAG order rejects them',async()=>{
    const cases: [Record<string, TestFragment>,string,string][] = [
        [{root:{parents:['root']}},'root\n└─ root (cycle)\n','Dependency cycle: root -> root'],
        [{root:{parents:['a']},a:{parents:['root']}},'root\n└─ a\n   └─ root (cycle)\n','Dependency cycle: root -> a -> root']
    ];
    for(const [data,tree,diagnostic] of cases){
        const {source,reads}=setup(data),graph=ok(await discoverAll(source,'root'))
        assert.equal(reads.length,Object.keys(data).length);assert.equal(renderTree(graph,n=>n),tree)
        assert.deepEqual(dependencyOrder(graph),{errors:[diagnostic]})
    }
})
test('Haskell independent validation accumulates warnings and errors; acquisition includes chain',async()=>{
    const {source}=setup({root:{parents:['a','b']},a:{},b:{}})
    const graph=ok(await discoverAll(source,'root'))
    const result=traverseFragments(graph,(n,v)=>n==='root'?{value:v,warnings:['root warning']}:{errors:[n+' bad'],warnings:[n+' warning']})
    assert.deepEqual(result,{errors:['a bad','b bad'],warnings:['root warning','a warning','b warning']})
    const missing=setup({root:{parents:['a']},a:{parents:['none']}})
    assert.deepEqual(await discoverAll(missing.source,'root'), {errors:['root -> a -> none: missing none'], warnings:[]})
})
