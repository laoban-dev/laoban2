import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,readFile,writeFile,rm,readdir,stat} from 'node:fs/promises';
import {join} from 'node:path';
import {fixture} from '../test-support/init-fixture.mjs';

test('Haskell list/selection flag conflicts and invalid names do not create target',async t=>{
    const {root,run}=await fixture(t);
    for(const options of [
        ['--list','--demo-typescript'],['--list','--demo','standard'],['--list','--directory','new'],
        ['--list','--force'],['--list','project'],['--demo-typescript','--demo','standard'],['--demo','../escape'],
        ['--demo','unknown'],['..'],['../outside'],['a/b'],['a\\b'],['CON'],['C:demo'],['two','names'],['--nuke'],['--demo-root','missing'],['--directory']
    ]){
        const result=await run('init',...options);assert.notEqual(result.status,0,options.join(' '));assert.ok(result.stderr);assert.deepEqual(await readdir(root),[]);
    }
});
