import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {mkdtemp,mkdir,writeFile,readFile,rm,symlink,access} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
const require=createRequire(import.meta.url);
const {valueOrThrow:ok}=require('@laoban/errors');
const {captureModuleUpdate,applyUpdates}=require('@laoban/generation');
const {localUpdateAccess}=require('../src/index');
const {inspectLocalPath,readLocalBinaryFile,readLocalDirectoryEntries}=require('@laoban/filesystem-local');
const file=(target,content,ownership='managed')=>({target,bytes:Buffer.from(content),ownership,sources:[]});
const plan=(files,initialise=[])=>({files,initialise});
test('local adapter protects nested ownership, links, occupied parents and case aliases; performs actual binary updates',async t=>{
    const root=await mkdtemp(join(tmpdir(),'laoban-update-'));t.after(()=>rm(root,{recursive:true,force:true}));
    await mkdir(join(root,'module'));await writeFile(join(root,'module','module.laoban.yaml'),'name: module');
    await writeFile(join(root,'module','old'),Buffer.from([1,2,3]));
    await writeFile(join(root,'module','untouched'),'untouched');
    await mkdir(join(root,'module','nested'));await writeFile(join(root,'module','nested','module.laoban.yaml'),'name: nested');
    await mkdir(join(root,'module','workspace','.laoban'),{recursive:true});
    const a=localUpdateAccess(root,inspectLocalPath,readLocalBinaryFile,readLocalDirectoryEntries);
    await assert.rejects(a.observe('module','nested/x'),/ownership boundary/);
    await assert.rejects(a.observe('module','workspace/x'),/ownership boundary/);
    await assert.rejects(a.observe('module','old/child'),/ancestor/);
    await assert.rejects(a.observe('module','OLD'),/spelling/);
    await assert.rejects(a.observe('module','../x'),/Unsafe/);
    try{
        await symlink(join(root,'module','nested'),join(root,'module','linked'),process.platform==='win32'?'junction':'dir');
        await assert.rejects(a.observe('module','linked/x'),/Nonordinary/);
    }catch(e){if(!['EPERM','EACCES'].includes(e.code))throw e;}
    const generated=plan([file('old',Buffer.from([0,255,4])),file('src/sub/new','new'),file('untouched','not changed','create-if-missing')]);
    const p=ok(await captureModuleUpdate(a,'module','module','t',generated));
    await assert.rejects(access(join(root,'module','src')));
    assert.deepEqual(ok(await applyUpdates(a,{modules:[p]})),['module/old','module/src/sub/new']);
    assert.deepEqual(await readFile(join(root,'module','old')),Buffer.from([0,255,4]));
    assert.equal(await readFile(join(root,'module','src','sub','new'),'utf8'),'new');
    assert.equal(await readFile(join(root,'module','untouched'),'utf8'),'untouched');
    assert.deepEqual(ok(await applyUpdates(a,{modules:[ok(await captureModuleUpdate(a,'module','module','t',generated))]})),[]);
});
