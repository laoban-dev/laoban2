import {test} from 'node:test'
import assert from 'node:assert/strict'
import {join,dirname,resolve} from 'node:path'
import {run, json, fixture} from '../test-support/config-fixture.mjs';

test('Haskell config CLI stages, workspace discovery, reduction, explicit roots and contexts',async t=>{
    const {root,deep,write}=await fixture(t)
    const tree=json(await run(deep,'tree','--json'))
    assert.equal(tree.root,'.laoban/laoban.yaml');assert.equal(tree.fragments[tree.root].length,1)
    assert.equal(json(await run(deep,'tree','--no-reduction','--json')).fragments[tree.root].length,2)
    const text=await run(deep,'tree');assert.match(text.stdout,/lang.yaml/);assert.equal(text.stderr,'')
    const raw=json(await run(deep,'view','--stage','fragments','--json'));assert.equal(raw.fragments[raw.root].value.parents.length,2)
    const canonical=json(await run(deep,'view','--json'));assert.deepEqual(canonical.order,['.laoban/common.yaml','.laoban/lang.yaml','.laoban/laoban.yaml'])
    const merged=json(await run(deep,'view','--stage','merged','--json'));assert.equal(merged.scripts.compile.steps.length,0)
    const effective=json(await run(deep,'view','--stage','effective','--context','context.json','--json'))
    assert.equal(effective.scripts.compile.steps[0].action.command,'pnpm run build');assert.deepEqual(effective.contributions.map(c=>c.included),[true,true,true])
    const human=await run(deep,'view','--stage','effective','--context','context.json');assert.equal(human.status,0,human.stderr);assert.match(human.stdout,/command: pnpm run build/)
    await write('alternate.json',{scripts:{x:{description:'X',script:'echo x'}}})
    assert.equal(json(await run(deep,'view','--file',join(root,'alternate.json'),'--json')).root,'alternate.json')
    assert.equal(json(await run(deep,'view','--directory',root,'--file','alternate.json','--json')).root,'alternate.json')
    for(const args of [['view','--stage','invalid'],['view','--context','context.json'],['view','--stage','effective'],['tree','--directory','missing']]){
        const r=await run(deep,...args,'--json');assert.notEqual(r.status,0,args.join(' '));assert.equal(r.stdout,'');assert.ok(r.stderr)
    }
    await write('modules/a/context.json',false)
    assert.match((await run(deep,'view','--stage','merged','--context','context.json')).stderr,/context object/)
})
