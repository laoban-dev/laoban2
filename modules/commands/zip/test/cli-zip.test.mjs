import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import {mkdtemp, writeFile, mkdir, readFile, rm, cp} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join, basename} from 'node:path';
import {unzipSync} from 'fflate';
import {sourcePreload,runCli} from '../test-support/cli-fixture.mjs';

test('zip CLI uses Git root and walker selection, including authored Laoban configuration',async t=>{
    const root=await mkdtemp(join(tmpdir(),'laoban-cli-'));t.after(()=>rm(root,{recursive:true,force:true}));
    execFileSync('git',['init','-q',root]);
    await mkdir(join(root,'modules'));await mkdir(join(root,'.laoban'));
    await writeFile(join(root,'.gitignore'),'*.zip\n*.log\n');
    await writeFile(join(root,'.laoban','laoban.yaml'),'name: sample\n');
    const guide=await readFile(new URL('../../../../.laoban/AI_DELIVERY.md',import.meta.url));
    await writeFile(join(root,'.laoban','AI_DELIVERY.md'),guide);
    for(const name of ['bundles','templates','reporters']){
        await mkdir(join(root,'.laoban',name));
        await writeFile(join(root,'.laoban',name,'example.txt'),name);
    }
    await writeFile(join(root,'.laoban','config.yaml'),'private');
    await mkdir(join(root,'.laoban','state'));
    await writeFile(join(root,'.laoban','state','threads.json'),'private task state');
    await writeFile(join(root,'modules','a.ts'),'export {}');
    await writeFile(join(root,'modules','private.log'),'not included');
    const cli=fileURLToPath(new URL('../test-support/entry.cjs',import.meta.url));
    const result=await runCli(root,['zip','--directory',join(root,'modules')]);
    assert.equal(result.status,0,result.stderr);const first=result.stdout.trim();
    const second=execFileSync(process.execPath,[...sourcePreload,cli,'zip'],{cwd:join(root,'modules'),encoding:'utf8'}).trim();
    assert.match(basename(first),/-001\.zip$/);assert.match(basename(second),/-002\.zip$/);
    const archive=unzipSync(await readFile(second));
    assert.deepEqual(Object.keys(archive).sort(),['.gitignore','.laoban/AI_DELIVERY.md','.laoban/laoban.yaml','.laoban/review.json','.laoban/bundles/example.txt','.laoban/templates/example.txt','.laoban/reporters/example.txt','modules/a.ts'].sort());
    assert.deepEqual(Buffer.from(archive['.laoban/AI_DELIVERY.md']),guide);
    assert.equal(Buffer.from(archive['modules/a.ts']).toString(),'export {}');
    const review=JSON.parse(Buffer.from(archive['.laoban/review.json']).toString());
    assert.equal(review.commitSha,null);assert.equal(review.dirty,true);
});

test('actual ZIP reports metrics and profile; focus independent of enablement and position', async t => {
    const root=await mkdtemp(join(tmpdir(),'laoban-observed-'));t.after(()=>rm(root,{recursive:true,force:true}));
    execFileSync('git',['init','-q',root]);
    await writeFile(join(root,'.gitignore'),'*.zip\n*.log\n');
    await writeFile(join(root,'a.txt'),'include');
    await writeFile(join(root,'b.log'),'ignore');
    const run=(...args)=>runCli(root,args);
    const all=await run('--metrics','zip','--profile','--debug');
    assert.equal(all.status,0,all.stderr);assert.match(all.stdout,/\[zip\]/);assert.match(all.stdout,/\[files\]/);
    assert.match(all.stdout,/zip: 1\n/);assert.match(all.stdout,/zip.files.zipped: 2\n/);assert.match(all.stdout,/files.ignored: 1\n/);
    for(const label of ['zip.total','zip.write','files.walk','files.read','files.read.file'])assert.ok(all.stdout.includes(label),label);
    const files=await run('zip','--metrics','--profile','--debug','--focus','laoban:files');
    assert.equal(files.status,0,files.stderr);assert.match(files.stdout,/\[files\]/);assert.doesNotMatch(files.stdout,/\[zip\]|zip.files.zipped|zip.total|zip.write/);
    const zip=await run('--focus','zip','zip','--metrics','--profile');
    assert.equal(zip.status,0,zip.stderr);assert.match(zip.stdout,/zip.files.zipped: 2/);assert.doesNotMatch(zip.stdout,/files\.walk|files\.ignored|\[zip\]/);
    const quiet=await run('zip','--focus','files');assert.equal(quiet.status,0);assert.match(quiet.stdout.trim(),/\.zip$/);assert.equal(quiet.stdout.trim().split('\n').length,1);
});

test('ZIP failure is not swallowed and still reports attempt, failure and duration', async t => {
    const root=await mkdtemp(join(tmpdir(),'laoban-no-git-'));t.after(()=>rm(root,{recursive:true,force:true}));
    const result=await runCli(root,['zip','--directory',join(root,'does-not-exist'),'--metrics','--profile']);
    assert.notEqual(result.status,0);assert.ok(result.stderr);assert.match(result.stdout,/zip: 1\n/);assert.match(result.stdout,/zip.failure: 1\n/);assert.match(result.stdout,/zip.total/);assert.doesNotMatch(result.stdout,/zip.files.zipped/);
});
