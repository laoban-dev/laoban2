import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdir,mkdtemp,writeFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {nativeLaobanVersion,nativeRuntimeVersions} from '../src';

test('version resolves source, prepared dist and installed package without using cwd',async t=>{
    const root=await mkdtemp(join(tmpdir(),'laoban-version-'));
    t.after(()=>rm(root,{recursive:true,force:true}));
    const source=join(root,'src','index.ts'),dist=join(root,'dist','index.js');
    await mkdir(join(root,'src'));
    await writeFile(source,'');
    await writeFile(join(root,'package.json'),JSON.stringify({name:'laoban',version:'0.0.0'}));
    assert.equal(await nativeLaobanVersion(source),'locally');
    await mkdir(join(root,'dist'));
    await writeFile(dist,'');
    assert.equal(await nativeLaobanVersion(dist),'locally');
    await writeFile(join(root,'dist','package.json'),JSON.stringify({name:'laoban',version:'2.2.0-alpha.3'}));
    assert.equal(await nativeLaobanVersion(source),'2.2.0-alpha.3');
    assert.equal(await nativeLaobanVersion(dist),'2.2.0-alpha.3');
    const installed=join(root,'index.js');
    await writeFile(installed,'');
    await writeFile(join(root,'package.json'),JSON.stringify({name:'laoban',version:'2.2.0'}));
    assert.equal(await nativeLaobanVersion(installed),'2.2.0');
    await writeFile(join(root,'package.json'),'{broken');
    assert.equal(await nativeLaobanVersion(installed),'locally');
    assert.ok(nativeRuntimeVersions().node);
});
