import {createRequire as requireFormats} from 'node:module';
const testFormats=requireFormats(import.meta.url)('@laoban/config-discovery').standardFileFormats(requireFormats(import.meta.url)('@laoban/yaml-format').yamlFileFormat);
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,mkdir,writeFile,rm,realpath} from 'node:fs/promises'
import {join,dirname} from 'node:path'
import {memoryCli, memoryCommand, invokeMemoryAction, newMemoryOutput, parseModule, valueOrThrow, registerCommands, run, json, fixture} from '../test-support/module-graph-fixture.mjs';

test('Haskell empty workspace and focused observability; failures count while no JSON is emitted',async t=>{
    const {root,deep,write}=await fixture(t)
    const empty=join(root,'empty');await mkdir(join(empty,'.laoban'),{recursive:true});await writeFile(join(empty,'.laoban','laoban.yaml'),'{}')
    const view=json(await run(empty,'--json'));assert.equal(view.moduleCount,0);assert.deepEqual(view.modules,[]);assert.deepEqual(view.cycles,[])
    const focused=await run(deep,'-m','^app$','--metrics','--profile','--debug','--focus','module-graph')
    assert.equal(focused.status,0);assert.match(focused.stdout,/\[module-graph\]/);assert.match(focused.stdout,/module-graph.construct: 1/);assert.match(focused.stdout,/Modules: 1\/4/);assert.doesNotMatch(focused.stdout,/\[files\]|module-graph.load/)
    const files=await run(deep,'--metrics','--debug','--focus','files');assert.match(files.stdout,/module-graph.load: 1/);assert.doesNotMatch(files.stdout,/module-graph.construct: 1/)
    await write('orphan/module.laoban.yaml','name: orphan\nlinks: [missing]')
    const failed=await run(deep,'--metrics','--focus','module-graph','--json');assert.notEqual(failed.status,0);assert.match(failed.stdout,/module-graph.construct.failure: 1/);assert.doesNotMatch(failed.stdout,/"moduleCount"/)
})

test('memory CLI executes actual declaration without Commander or filesystem; reduction option is shared',async()=>{
    const root=memoryCommand('laoban'),output=newMemoryOutput(),error=newMemoryOutput(),calls=[]
    const members=[{name:'a',links:['b','c']},{name:'b',links:['c']},{name:'c'}].map(module=>valueOrThrow(parseModule(module.name+'/module.laoban.yaml',module)))
    const project={definition:{identity:{name:'demo',description:null,directory:'root'},references:[]},componentDefinitions:new Map(),modules:members}
    registerCommands(memoryCli,root,{formats:testFormats,cwd:()=>'/cwd',output:output.write,error:error.write,zip:async()=>{throw Error('not zip')},
        loadWorkspace:async()=>{throw Error('not knowledge')},configFiles:{paths:requireFormats(import.meta.url)('@laoban/filesystem-local').nativePathOperations},loadProject:async directory=>{calls.push(directory);return {value:project}}})
    const command=root.children.find(c=>c.name==='admin').children.find(c=>c.name==='module-graph')
    assert.ok(command.options.some(o=>o.flags==='--no-reduction'));assert.deepEqual(calls,[])
    await invokeMemoryAction(command,[],{directory:'explicit',json:true,reduction:false,module:'^a$'})
    assert.deepEqual(calls,['explicit']);assert.deepEqual(JSON.parse(output.read()).modules[0].dependencies,[{target:'b',kinds:['links']},{target:'c',kinds:['links']}])
})
