import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,mkdir,writeFile,rm,realpath} from 'node:fs/promises'
import {runCliProcess} from '../test-support/cli-fixture.mjs';
import {run, json, fixture} from '../test-support/module-graph-fixture.mjs';

test('Haskell graph CLI contract: complete labelled graph, root/isolated modules, default reduction and exact JSON',async t=>{
    const {root,project,deep}=await fixture(t)
    const full=await run(deep,'--no-reduction')
    assert.equal(full.status,0,full.stderr)
    for(const line of ['Modules: 4/4','app  [project: workspace]  app','base  [project: workspace]  .','lib  [project: workspace]  lib','orphan  [project: workspace]  orphan','  -> base [devLinks]','  -> lib [links, devLinks, peerLinks]','Cycles (workspace): none'])assert.ok(full.stdout.split('\n').includes(line),line)
    const document=json(await run(deep,'--json','--no-reduction'))
    assert.deepEqual(document,{root:(await realpath(project)).replace(/\\/g,'/'),moduleCount:4,selectedModuleCount:4,modules:[
        {name:'app',project:'workspace',projectDirectory:'.',directory:'app',file:'app/module.laoban.yaml',component:'client',language:'typescript',description:'Application',dependencies:[{target:'base',kinds:['devLinks']},{target:'lib',kinds:['links','devLinks','peerLinks']}]},
        {name:'base',project:'workspace',projectDirectory:'.',directory:'.',file:'module.laoban.yaml',component:null,language:null,description:null,dependencies:[]},
        {name:'lib',project:'workspace',projectDirectory:'.',directory:'lib',file:'lib/module.laoban.yaml',component:'library',language:'haskell',description:null,dependencies:[{target:'base',kinds:['links']}]},
        {name:'orphan',project:'workspace',projectDirectory:'.',directory:'orphan',file:'orphan/module.laoban.yaml',component:null,language:null,description:null,dependencies:[]}
    ],cycles:[]})
    const reduced=await run(deep)
    assert.equal(reduced.status,0);assert.doesNotMatch(reduced.stdout,/-> base \[devLinks\]/);assert.match(reduced.stdout,/-> lib \[links, devLinks, peerLinks\]/)
    assert.deepEqual(json(runCliProcess(root,['admin','module-graph','--directory','workspace with spaces','--json','--no-reduction'])),document)
    assert.doesNotMatch(full.stdout,/ignored-child/)
})

test('Haskell selectors are projection of sources, not graph; reduction considers hidden nodes and edges',async t=>{
    const {deep}=await fixture(t)
    const reduced=json(await run(deep,'--json','-m','^app$','-c','^client$','--project','^workspace$','--folder','^app$'))
    assert.equal(reduced.moduleCount,4);assert.equal(reduced.selectedModuleCount,1)
    assert.deepEqual(reduced.modules[0].dependencies,[{target:'lib',kinds:['links','devLinks','peerLinks']}])
    const raw=json(await run(deep,'--json','--no-reduction','-m','^app$','-c','^client$'))
    assert.deepEqual(raw.modules[0].dependencies,[{target:'base',kinds:['devLinks']},{target:'lib',kinds:['links','devLinks','peerLinks']}])
    const empty=json(await run(deep,'--json','-m','^app$','-c','^library$'))
    assert.equal(empty.moduleCount,4);assert.equal(empty.selectedModuleCount,0);assert.deepEqual(empty.modules,[])
})
