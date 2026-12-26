import {createRequire} from 'node:module';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,rm,readdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

import {debtFixture} from '../../commands/inspect/test-support/debt-fixture.mjs';
const {runCli}=createRequire(import.meta.url)('../test-support/cli-fixture');
const fixture=t=>debtFixture(runCli,t);
test('debt command reports invalid authored debt before filters; invalid debt does not affect ordinary scripts',async t=>{
    const {run,put,root}=await fixture(t);
    await put('debt.yaml',{execution:{bad:{type:'missing',description:'x'}}});
    const bad=await run(['debt','--component','foundation','--json']);
    assert.notEqual(bad.status,0);
    assert.match(bad.stderr,/unknown debt type missing/);
    assert.equal(bad.stdout,'');
    const vocabulary=await run(['debt','types','--json']);
    assert.equal(vocabulary.status,0,vocabulary.stderr);
    assert.equal(JSON.parse(vocabulary.stdout).length,2);
    await writeFile(join(root,'module.laoban.yaml'),JSON.stringify({name:'test-module',component:'execution'}));
    await put('laoban.yaml',{scripts:{probe:{description:'Probe',script:'global:echo probe'}}});
    const r=await run(['probe','--dry-run']);
    assert.equal(r.status,0,r.stderr);
});
