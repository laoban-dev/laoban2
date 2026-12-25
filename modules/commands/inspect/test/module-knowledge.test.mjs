import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, mkdir, writeFile, rm, realpath, access} from 'node:fs/promises';
import {run, json, slash, fixture} from '../test-support/module-knowledge-fixture.mjs';

test('Haskell admin variables: real dictionary, important/full projection, selectors and stable machine-readable JSON',async t=>{
    const {root,deep}=await fixture(t),canonical=slash(await realpath(root));
    const result=await run(deep,'variables','-m','^a$','-c','^example$','--project','^example-project$','--folder','^a$','--json');
    assert.equal(result.stderr,'');
    assert.deepEqual(json(result),{root:canonical,modules:[{name:'a',directory:'a',variables:{
        tool:'pnpm',language:'typescript',module:{name:'a',demo:true},
        component:{name:'example',description:'Example component',languages:['haskell','typescript']},
        moduleName:'a',laobanDirectory:canonical,moduleDirectory:canonical+'/a',moduleOffset:'a',projectOffset:'..'
    }}]});
    const full=json(await run(deep,'variables','--full','--json','--directory',root));
    assert.deepEqual(full.modules.map(m=>m.name),['a','b']);
    const a=full.modules[0].variables;
    assert.equal(a.custom,'full only');assert.equal(a.component.custom,'full only');assert.deepEqual(a.module.links,['b']);
    assert.deepEqual(a.project,{name:'example-project',description:'Example'});
    assert.equal(full.modules[1].variables.tool,'stack');
    assert.deepEqual(json(await run(deep,'variables','--module','^none$','--json')),{root:canonical,modules:[]});
    const text=await run(deep,'variables','-m','^a$');assert.equal(text.status,0,text.stderr);
    assert.match(text.stdout,/^a  a\n/);assert.match(text.stdout,/  tool: pnpm/);
});
