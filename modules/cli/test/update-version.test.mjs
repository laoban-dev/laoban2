import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,rm,access} from 'node:fs/promises';
import {join,dirname} from 'node:path';
import {parse, readVersion, state, run, json, fixture} from '../test-support/update-fixture.mjs';

test('one release version drives root and modules; version preview, idempotence and graph separation',async t=>{
    const {root,write}=await fixture(t);
    await write('.laoban/laoban.yaml',{name:'example',template:'root',templates:{base:'templates/base.yaml',root:'templates/root.yaml'}});
    await write('.laoban/version.yaml',state('1.2.3'));
    await write('.laoban/templates/root.yaml',{language:'typescript',files:[{file:'root-package',target:'package.json',parse:'json',inject:[{from:'version',to:'version'}]}]});
    await write('.laoban/templates/root-package',{private:true});
    await write('.laoban/templates/managed','module: ${moduleName}\n');
    const before=json(await run(root,'--minor','--dry-run','--json'));
    assert.deepEqual(before.version,{from:'1.2.3',to:'1.3.0'});
    assert.equal(before.modules.find(m=>m.directory==='.').template,'root');
    assert.deepEqual(await readVersion(root),state('1.2.3'));
    await assert.rejects(access(join(root,'package.json')));
    json(await run(root,'--minor','--json'));
    assert.deepEqual(await readVersion(root),state('1.3.0'));
    const manifest=JSON.parse(await readFile(join(root,'package.json'),'utf8'));
    assert.equal(manifest.name,'example');assert.equal(manifest.private,true);assert.equal(manifest.version,'1.3.0');
    const moduleBefore=await readFile(join(root,'a/managed.txt'),'utf8');
    json(await run(join(root,'a'),'--set-version','2.0.0-rc.1','--json'));
    assert.equal(JSON.parse(await readFile(join(root,'package.json'),'utf8')).version,'2.0.0-rc.1');
    assert.equal(await readFile(join(root,'a/managed.txt'),'utf8'),moduleBefore);
    const again=json(await run(root,'--json'));
    assert.equal(again.modules.find(m=>m.directory==='.').files[0].action,'unchanged');
    for(const flags of [['--major','--minor'],['--set-version','not-version'],['--patch','--module','a']]){
        assert.notEqual((await run(root,...flags)).status,0);
        assert.deepEqual(await readVersion(root),state('2.0.0-rc.1',0,0,1));
    }
    await write('a/managed.txt','edited');
    await rm(join(root,'b/managed.txt'));await mkdir(join(root,'b/managed.txt'));
    assert.notEqual((await run(root,'--major')).status,0);
    assert.deepEqual(await readVersion(root),state('2.0.0-rc.1',0,0,1));
    assert.equal(await readFile(join(root,'a/managed.txt'),'utf8'),'edited');
    assert.equal(JSON.parse(await readFile(join(root,'package.json'),'utf8')).version,'2.0.0-rc.1');
});

test('unversioned workspaces can initialise version.yaml explicitly without changing module selection on ordinary updates',async t=>{
    const {root}=await fixture(t);
    json(await run(root,'--set-version','0.1.0','--json'));
    assert.deepEqual(await readVersion(root),state('0.1.0'));
});
