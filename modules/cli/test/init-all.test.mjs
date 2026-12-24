import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,readFile,writeFile,rm,readdir,stat} from 'node:fs/promises';
import {join} from 'node:path';
import {fixture} from '../test-support/init-fixture.mjs';

test('init --all creates one child per demo, preflights the whole batch and keeps siblings',async t=>{
    const {root,success,run}=await fixture(t);
    const parent=join(root,'examples');
    const names=['java','react','standard','typescript'];
    assert.match(await success('init','--all','--directory','examples'),/Initialised all demos/);
    assert.deepEqual((await readdir(parent)).sort(),names);
    for(const name of names)assert.ok((await stat(join(parent,name,'.laoban','laoban.yaml'))).isFile());
    await assert.rejects(stat(join(parent,'.laoban')));
    await writeFile(join(parent,'notes.txt'),'keep');
    await writeFile(join(parent,'typescript','notes.txt'),'module note');
    assert.notEqual((await run('init','--all','--directory',parent)).status,0);
    await success('init','--all','--directory',parent,'--force');
    assert.equal(await readFile(join(parent,'notes.txt'),'utf8'),'keep');
    assert.equal(await readFile(join(parent,'typescript','notes.txt'),'utf8'),'module note');
    await success('init','--all');
    for(const name of names)assert.ok((await stat(join(root,name,'.laoban','laoban.yaml'))).isFile());
    const blocked=join(root,'blocked');
    await mkdir(join(blocked,'typescript'),{recursive:true});
    await writeFile(join(blocked,'typescript','README.md'),'existing');
    assert.notEqual((await run('init','--all','--directory',blocked)).status,0);
    assert.deepEqual(await readdir(blocked),['typescript']);
    assert.equal(await readFile(join(blocked,'typescript','README.md'),'utf8'),'existing');
    for(const args of [['my-app'],['.'],['--demo','java'],['--demo-typescript'],['--list']]){
        const invalid=await run('init','--all','--directory','invalid',...args);
        assert.notEqual(invalid.status,0,args.join(' '));
        assert.match(invalid.stderr,/--all/);
        await assert.rejects(stat(join(root,'invalid')));
    }
});
