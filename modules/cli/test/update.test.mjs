import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,rm,access} from 'node:fs/promises';
import {join,dirname} from 'node:path';
import {run, json, fixture} from '../test-support/update-fixture.mjs';

test('update dry run, current module, selectors, preservation, initialisation and idempotence',async t=>{
    const {root,write}=await fixture(t);
    await write('a/keep.txt','user');await write('a/managed.txt','old');
    const preview=json(await run(join(root,'a'),'--dry-run','--json'));
    assert.equal(preview.dryRun,true);assert.deepEqual(preview.modules.map(m=>m.name),['a']);
    assert.deepEqual(preview.modules[0].files.map(f=>f.action),['replace','preserve','create']);
    assert.equal(await readFile(join(root,'a','managed.txt'),'utf8'),'old');await assert.rejects(access(join(root,'a','src')));
    const actual=json(await run(join(root,'a'),'--json'));
    assert.equal(actual.dryRun,false);assert.deepEqual(actual.modules[0].files,preview.modules[0].files);
    assert.equal(await readFile(join(root,'a','managed.txt'),'utf8'),'module: a\n');
    assert.equal(await readFile(join(root,'a','keep.txt'),'utf8'),'user');
    assert.equal(await readFile(join(root,'a','src','index.ts'),'utf8'),'export const name = "a";\n');
    await assert.rejects(access(join(root,'b','managed.txt')));
    const repeated=json(await run(root,'--module','^a$','--json'));
    assert.deepEqual(repeated.modules[0].files.map(f=>f.action),['unchanged','preserve','skip-initialised']);
    const all=json(await run(join(root,'a'),'--all','--json'));
    assert.deepEqual(all.modules.map(m=>[m.name,m.template]),[['a','base'],['b','base'],['legacy',null]]);
    assert.equal(await readFile(join(root,'b','managed.txt'),'utf8'),'module: b\n');
});

test('late preflight conflict prevents writes in earlier selected module; dry run fails identically',async t=>{
    const {root}=await fixture(t);await mkdir(join(root,'b','managed.txt'));
    for(const options of [[],['--dry-run']]){
        const r=await run(root,'--json',...options);assert.notEqual(r.status,0);assert.equal(r.stdout,'');
        assert.match(r.stderr,/ordinary file/);await assert.rejects(access(join(root,'a','managed.txt')));
    }
});
