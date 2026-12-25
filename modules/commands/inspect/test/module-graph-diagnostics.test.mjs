import {test} from 'node:test'
import assert from 'node:assert/strict'
import {join,dirname} from 'node:path'
import {run, json, lib, fixture} from '../test-support/module-graph-fixture.mjs';

test('Haskell cycle and self-link diagnostics survive selectors; blocked vertices are not cyclic; exact internal labelled edges',async t=>{
    const {deep,write}=await fixture(t)
    await write('lib/module.laoban.yaml',lib+'devLinks: [app]')
    const cycle=await run(deep,'--json','-m','^orphan$')
    assert.match(cycle.stderr,/Warning: Transitive reduction skipped: graph contains cycles/)
    const document=json(cycle)
    assert.deepEqual(document.cycles,[{modules:['app','lib'],edges:[{source:'app',target:'lib',kinds:['links','devLinks','peerLinks']},{source:'lib',target:'app',kinds:['devLinks']}]}])
    assert.equal(document.selectedModuleCount,1)
    const text=await run(deep,'-m','^orphan$')
    for(const line of ['Modules: 1/4','Cycles (workspace):','  app, lib','    app -> lib [links, devLinks, peerLinks]','    lib -> app [devLinks]'])assert.ok(text.stdout.split('\n').includes(line),line)
    const full=await run(deep,'--no-reduction','--json');assert.equal(full.stderr,'');assert.deepEqual(json(full).cycles,document.cycles)
    await write('lib/module.laoban.yaml',lib)
    await write('orphan/module.laoban.yaml','name: orphan\npeerLinks: [orphan]')
    assert.deepEqual(json(await run(deep,'--json','-m','^nothing$')).cycles,[{modules:['orphan'],edges:[{source:'orphan',target:'orphan',kinds:['peerLinks']}]}])
})

test('Haskell graph validates entire workspace before display, including unselected unknown endpoints and duplicates',async t=>{
    const {deep,write}=await fixture(t)
    for(const args of [['--directory','missing'],['--module','['],['--component','['],['--project','['],['--folder','['],['--module']]){
        const result=await run(deep,'--json',...args);assert.notEqual(result.status,0,args.join(' '));assert.equal(result.stdout,'')
    }
    await write('orphan/module.laoban.yaml','name: orphan\nlinks: [missing-target]\npeerLinks: [missing-target, other]')
    let result=await run(deep,'--json','-m','^app$')
    assert.notEqual(result.status,0);assert.equal(result.stdout,'');assert.match(result.stderr,/Unknown dependency "missing-target" \(links, peerLinks\)/);assert.match(result.stderr,/Unknown dependency "other"/)
    await write('orphan/module.laoban.yaml','name: lib')
    result=await run(deep,'--json','-m','^app$')
    assert.notEqual(result.status,0);assert.equal(result.stdout,'');assert.match(result.stderr,/Duplicate module name/)
})
