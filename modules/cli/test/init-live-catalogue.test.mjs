import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,readFile,writeFile,rm,readdir,stat} from 'node:fs/promises';
import {join} from 'node:path';
import {fixture} from '../test-support/init-fixture.mjs';

test('Haskell live catalogue option, repeat/force, preflight late conflict, explicit current directory',async t=>{
    const {root,success,run}=await fixture(t),demo=join(root,'catalogue','custom');
    await mkdir(join(demo,'.laoban'),{recursive:true});await mkdir(join(demo,'src'));
    await writeFile(join(demo,'.laobanKeep'),'/.laoban/laoban.yaml\n');
    await writeFile(join(demo,'.laoban','laoban.yaml'),'name: custom\n');
    await writeFile(join(demo,'src','main.ts'),'first');
    const args=['--demo-root','catalogue'];
    assert.equal(await success('init',...args,'--list'),'custom\n');
    await mkdir(join(root,'collision','src'),{recursive:true});await writeFile(join(root,'collision','src','main.ts'),'keep');
    assert.notEqual((await run('init','.',...args,'--demo','custom','--directory','collision')).status,0);
    await assert.rejects(stat(join(root,'collision','.laoban')));
    await success('init','dest',...args,'--demo','custom');
    await writeFile(join(demo,'src','main.ts'),'changed');
    await success('init','dest',...args,'--demo','custom','--force');
    assert.equal(await readFile(join(root,'dest','src','main.ts'),'utf8'),'changed');
    await success('init',...args,'--demo','custom');assert.equal(await readFile(join(root,'custom','src','main.ts'),'utf8'),'changed');
    await success('init','.',...args,'--demo','custom');assert.equal(await readFile(join(root,'src','main.ts'),'utf8'),'changed');
    await success('init','--all',...args,'--directory','batch');
    assert.deepEqual(await readdir(join(root,'batch')),['custom']);
    assert.equal(await readFile(join(root,'batch','custom','src','main.ts'),'utf8'),'changed');
});
