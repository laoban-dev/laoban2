const sourcePreload=['--conditions=development',createRequire(import.meta.url).resolve('ts-node/dist/bin.js'),'--transpile-only','--project',fileURLToPath(new URL('../../../tsconfig.json',import.meta.url))];
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {mkdtemp,mkdir,writeFile,rm,realpath} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join,dirname} from 'node:path'
import {fileURLToPath} from 'node:url'
const {memoryCli,memoryCommand,invokeMemoryAction}=require('@laoban/cli-transport');
const {newMemoryOutput}=require('@laoban/observability');
const {parseModule}=require('@laoban/module-discovery');
const {valueOrThrow}=require('@laoban/errors');
const {registerCommands}=require('../src/commands');
const cli=fileURLToPath(new URL('../src/index.ts',import.meta.url))
const run=(cwd,...args)=>spawnSync(process.execPath,[...sourcePreload,cli,'admin','module-graph',...args],{cwd,encoding:'utf8'})
const json=result=>{assert.equal(result.status,0,result.stderr);return JSON.parse(result.stdout)}
const lib='name: lib\nlanguage: haskell\ncomponent: library\nlinks: [base]\n'
async function fixture(t){
    const root=await mkdtemp(join(tmpdir(),'laoban-module-graph-'));t.after(()=>rm(root,{recursive:true,force:true}))
    const project=join(root,'workspace with spaces')
    const write=async(relative,text)=>{const path=join(project,relative);await mkdir(dirname(path),{recursive:true});await writeFile(path,text)}
    await write('.laoban/laoban.yaml','name: workspace')
    await write('app/module.laoban.yaml','name: app\nlanguage: typescript\ncomponent: client\ndescription: Application\nlinks: [lib, lib]\ndevLinks: [base, lib]\npeerLinks: [lib]')
    await write('lib/module.laoban.yaml',lib)
    await write('module.laoban.yaml','name: base')
    await write('orphan/module.laoban.yaml','name: orphan')
    await write('child/.laoban/laoban.yaml','name: child')
    await write('child/module.laoban.yaml','name: ignored-child')
    const deep=join(project,'app','src');await mkdir(deep,{recursive:true})
    return {root,project,deep,write}
}
test('Haskell graph CLI contract: complete labelled graph, root/isolated modules, default reduction and exact JSON',async t=>{
    const {root,project,deep}=await fixture(t)
    const full=run(deep,'--no-reduction')
    assert.equal(full.status,0,full.stderr)
    for(const line of ['Modules: 4/4','app  [project: workspace]  app','base  [project: workspace]  .','lib  [project: workspace]  lib','orphan  [project: workspace]  orphan','  -> base [devLinks]','  -> lib [links, devLinks, peerLinks]','Cycles (workspace): none'])assert.ok(full.stdout.split('\n').includes(line),line)
    const document=json(run(deep,'--json','--no-reduction'))
    assert.deepEqual(document,{root:(await realpath(project)).replace(/\\/g,'/'),moduleCount:4,selectedModuleCount:4,modules:[
        {name:'app',project:'workspace',projectDirectory:'.',directory:'app',file:'app/module.laoban.yaml',component:'client',language:'typescript',description:'Application',dependencies:[{target:'base',kinds:['devLinks']},{target:'lib',kinds:['links','devLinks','peerLinks']}]},
        {name:'base',project:'workspace',projectDirectory:'.',directory:'.',file:'module.laoban.yaml',component:null,language:null,description:null,dependencies:[]},
        {name:'lib',project:'workspace',projectDirectory:'.',directory:'lib',file:'lib/module.laoban.yaml',component:'library',language:'haskell',description:null,dependencies:[{target:'base',kinds:['links']}]},
        {name:'orphan',project:'workspace',projectDirectory:'.',directory:'orphan',file:'orphan/module.laoban.yaml',component:null,language:null,description:null,dependencies:[]}
    ],cycles:[]})
    const reduced=run(deep)
    assert.equal(reduced.status,0);assert.doesNotMatch(reduced.stdout,/-> base \[devLinks\]/);assert.match(reduced.stdout,/-> lib \[links, devLinks, peerLinks\]/)
    assert.deepEqual(json(run(root,'--directory','workspace with spaces','--json','--no-reduction')),document)
    assert.doesNotMatch(full.stdout,/ignored-child/)
})
test('Haskell selectors are projection of sources, not graph; reduction considers hidden nodes and edges',async t=>{
    const {deep}=await fixture(t)
    const reduced=json(run(deep,'--json','-m','^app$','-c','^client$','--project','^workspace$','--folder','^app$'))
    assert.equal(reduced.moduleCount,4);assert.equal(reduced.selectedModuleCount,1)
    assert.deepEqual(reduced.modules[0].dependencies,[{target:'lib',kinds:['links','devLinks','peerLinks']}])
    const raw=json(run(deep,'--json','--no-reduction','-m','^app$','-c','^client$'))
    assert.deepEqual(raw.modules[0].dependencies,[{target:'base',kinds:['devLinks']},{target:'lib',kinds:['links','devLinks','peerLinks']}])
    const empty=json(run(deep,'--json','-m','^app$','-c','^library$'))
    assert.equal(empty.moduleCount,4);assert.equal(empty.selectedModuleCount,0);assert.deepEqual(empty.modules,[])
})
test('Haskell cycle and self-link diagnostics survive selectors; blocked vertices are not cyclic; exact internal labelled edges',async t=>{
    const {deep,write}=await fixture(t)
    await write('lib/module.laoban.yaml',lib+'devLinks: [app]')
    const cycle=run(deep,'--json','-m','^orphan$')
    assert.match(cycle.stderr,/Warning: Transitive reduction skipped: graph contains cycles/)
    const document=json(cycle)
    assert.deepEqual(document.cycles,[{modules:['app','lib'],edges:[{source:'app',target:'lib',kinds:['links','devLinks','peerLinks']},{source:'lib',target:'app',kinds:['devLinks']}]}])
    assert.equal(document.selectedModuleCount,1)
    const text=run(deep,'-m','^orphan$')
    for(const line of ['Modules: 1/4','Cycles (workspace):','  app, lib','    app -> lib [links, devLinks, peerLinks]','    lib -> app [devLinks]'])assert.ok(text.stdout.split('\n').includes(line),line)
    const full=run(deep,'--no-reduction','--json');assert.equal(full.stderr,'');assert.deepEqual(json(full).cycles,document.cycles)
    await write('lib/module.laoban.yaml',lib)
    await write('orphan/module.laoban.yaml','name: orphan\npeerLinks: [orphan]')
    assert.deepEqual(json(run(deep,'--json','-m','^nothing$')).cycles,[{modules:['orphan'],edges:[{source:'orphan',target:'orphan',kinds:['peerLinks']}]}])
})
test('Haskell graph validates entire workspace before display, including unselected unknown endpoints and duplicates',async t=>{
    const {deep,write}=await fixture(t)
    for(const args of [['--directory','missing'],['--module','['],['--component','['],['--project','['],['--folder','['],['--module']]){
        const result=run(deep,'--json',...args);assert.notEqual(result.status,0,args.join(' '));assert.equal(result.stdout,'')
    }
    await write('orphan/module.laoban.yaml','name: orphan\nlinks: [missing-target]\npeerLinks: [missing-target, other]')
    let result=run(deep,'--json','-m','^app$')
    assert.notEqual(result.status,0);assert.equal(result.stdout,'');assert.match(result.stderr,/Unknown dependency "missing-target" \(links, peerLinks\)/);assert.match(result.stderr,/Unknown dependency "other"/)
    await write('orphan/module.laoban.yaml','name: lib')
    result=run(deep,'--json','-m','^app$')
    assert.notEqual(result.status,0);assert.equal(result.stdout,'');assert.match(result.stderr,/Duplicate module name/)
})
test('Haskell empty workspace and focused observability; failures count while no JSON is emitted',async t=>{
    const {root,deep,write}=await fixture(t)
    const empty=join(root,'empty');await mkdir(join(empty,'.laoban'),{recursive:true});await writeFile(join(empty,'.laoban','laoban.yaml'),'{}')
    const view=json(run(empty,'--json'));assert.equal(view.moduleCount,0);assert.deepEqual(view.modules,[]);assert.deepEqual(view.cycles,[])
    const focused=run(deep,'-m','^app$','--metrics','--profile','--debug','--focus','module-graph')
    assert.equal(focused.status,0);assert.match(focused.stdout,/\[module-graph\]/);assert.match(focused.stdout,/module-graph.construct: 1/);assert.match(focused.stdout,/Modules: 1\/4/);assert.doesNotMatch(focused.stdout,/\[files\]|module-graph.load/)
    const files=run(deep,'--metrics','--debug','--focus','files');assert.match(files.stdout,/module-graph.load: 1/);assert.doesNotMatch(files.stdout,/module-graph.construct: 1/)
    await write('orphan/module.laoban.yaml','name: orphan\nlinks: [missing]')
    const failed=run(deep,'--metrics','--focus','module-graph','--json');assert.notEqual(failed.status,0);assert.match(failed.stdout,/module-graph.construct.failure: 1/);assert.doesNotMatch(failed.stdout,/"moduleCount"/)
})
test('memory CLI executes actual declaration without Commander or filesystem; reduction option is shared',async()=>{
    const root=memoryCommand('laoban'),output=newMemoryOutput(),error=newMemoryOutput(),calls=[]
    const members=[{name:'a',links:['b','c']},{name:'b',links:['c']},{name:'c'}].map(module=>valueOrThrow(parseModule(module.name+'/module.laoban.yaml',module)))
    const project={definition:{identity:{name:'demo',description:null,directory:'root'},references:[]},componentDefinitions:new Map(),modules:members}
    registerCommands(memoryCli,root,{cwd:()=>'/cwd',output:output.write,error:error.write,zip:async()=>{throw Error('not zip')},
        loadWorkspace:async()=>{throw Error('not knowledge')},configFiles:{},loadProject:async directory=>{calls.push(directory);return {value:project}}})
    const command=root.children.find(c=>c.name==='admin').children.find(c=>c.name==='module-graph')
    assert.ok(command.options.some(o=>o.flags==='--no-reduction'));assert.deepEqual(calls,[])
    await invokeMemoryAction(command,[],{directory:'explicit',json:true,reduction:false,module:'^a$'})
    assert.deepEqual(calls,['explicit']);assert.deepEqual(JSON.parse(output.read()).modules[0].dependencies,[{target:'b',kinds:['links']},{target:'c',kinds:['links']}])
})
