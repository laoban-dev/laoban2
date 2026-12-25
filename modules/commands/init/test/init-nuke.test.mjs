import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,readFile,writeFile,rm,readdir,stat} from 'node:fs/promises';
import {join} from 'node:path';
import {fixture} from '../test-support/init-fixture.mjs';

test('Haskell nuke requires explicit confirmation, invalid demo leaves target intact, valid nuke resets only the target',async t=>{
    const {root,success,run}=await fixture(t);
    const demo=join(root,'catalogue','broken');await mkdir(demo,{recursive:true});await writeFile(join(demo,'README.md'),'invalid');
    const dir=join(root,'examples','myapp');
    assert.match(await success('init','myapp','--directory','examples'),/Next: run laoban update/);
    await writeFile(join(dir,'notes.txt'),'keep');await writeFile(join(dir,'.hidden'),'hidden');
    await success('update','--directory',dir);
    const generated=join(dir,'modules','domain','package.json');
    assert.ok((await stat(generated)).isFile());
    const base=['myapp','--directory','examples'];
    for(const args of [
        [...base,'--nuke'],['myapp','--force','--nuke'],['--list','--force','--nuke'],
        [...base,'--force','--nuke','--demo','missing'],
        [...base,'--force','--nuke','--demo-root','catalogue','--demo','broken']
    ]){
        const failed=await run('init',...args);assert.notEqual(failed.status,0,args.join(' '));assert.ok(failed.stderr);
        assert.equal(await readFile(join(dir,'notes.txt'),'utf8'),'keep');
        assert.ok((await stat(generated)).isFile());
    }
    const custom=join(root,'catalogue','valid');await mkdir(join(custom,'.laoban'),{recursive:true});
    await writeFile(join(custom,'.laobanKeep'),'/.laoban/laoban.yaml\n');
    await writeFile(join(custom,'.laoban','laoban.yaml'),'name: valid\n');
    assert.notEqual((await run('init','.','--demo-root','catalogue','--demo','valid','--directory','catalogue','--force','--nuke')).status,0);
    assert.equal(await readFile(join(custom,'.laoban','laoban.yaml'),'utf8'),'name: valid\n');
    assert.notEqual((await run('init','--all','--demo-root','catalogue','--directory','examples','--force','--nuke')).status,0);
    assert.equal(await readFile(join(dir,'notes.txt'),'utf8'),'keep');
    await success('init',...base,'--force','--nuke');
    await assert.rejects(stat(join(dir,'notes.txt')));await assert.rejects(stat(join(dir,'.hidden')));
    await assert.rejects(stat(generated));assert.ok((await stat(join(dir,'.laoban','laoban.yaml'))).isFile());
    await success('init','--all','--directory','examples','--force','--nuke');
    await writeFile(join(root,'examples','java','old'),'old');
    await writeFile(join(root,'examples','notes'),'keep');
    await success('init','--all','--directory','examples','--force','--nuke');
    await assert.rejects(stat(join(root,'examples','java','old')));
    assert.equal(await readFile(join(root,'examples','notes'),'utf8'),'keep');
    assert.ok((await stat(join(dir,'.laoban','laoban.yaml'))).isFile());
});
