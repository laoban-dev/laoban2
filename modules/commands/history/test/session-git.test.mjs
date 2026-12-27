import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
const {readSessionGit}=require('../src/session-git');
const {formatGitSnapshot}=require('@laoban/module-discovery');
const {localFileAccess,readLocalDirectoryEntries}=require('@laoban/filesystem-local');
const data=require('@laoban/session').filesystemSessionData({paths:localFileAccess.paths,inspect:localFileAccess.inspectEntry??localFileAccess.inspect,readBytes:localFileAccess.readBytes,list:readLocalDirectoryEntries});

test('old or missing metadata is optional, malformed and mismatched sessions are ignored, display sanitises controls',async t=>{
    const root=await mkdtemp(join(tmpdir(),'laoban-session-git-read-'));t.after(()=>rm(root,{recursive:true,force:true}));
    const session='2026-12-24-001-task',dir=join(root,'.laoban','sessions',session);
    await mkdir(dir,{recursive:true});
    const file=join(dir,'session.json'),git={kind:'repository',commitSha:'a'.repeat(40),commitMessage:'Subject\u001b[31m\nBody',dirty:false,changedFiles:[]};
    const read=()=>readSessionGit(data,root,session);
    assert.equal(await read(),undefined);
    for(const doc of [{schema:1,session,invocation:{}},{schema:1,session:'wrong',invocation:{git}},{schema:1,session,invocation:{git:{...git,dirty:true}}}]){
        await writeFile(file,JSON.stringify(doc));assert.equal(await read(),undefined);
    }
    await writeFile(file,'{bad');assert.equal(await read(),undefined);
    await writeFile(file,JSON.stringify({schema:1,session,invocation:{git}}));
    assert.deepEqual(await read(),git);
    await writeFile(file,JSON.stringify({schema:1,session,invocation:{metadata:{command:'task',git}}}));
    assert.deepEqual(await read(),git);
    assert.equal(await readSessionGit(data,root,'../other'),undefined);
    assert.equal(formatGitSnapshot(git),'Git: aaaaaaaaaaaa — Subject [31m');
    assert.equal(formatGitSnapshot({kind:'unavailable',reason:'no Git'}),'Git: unavailable');
});
