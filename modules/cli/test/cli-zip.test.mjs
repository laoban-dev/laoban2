import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import {mkdtemp, writeFile, mkdir, readFile, rm, cp} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join, basename} from 'node:path';
import {unzipSync} from 'fflate';
import {sourcePreload} from '../test-support/cli-fixture.mjs';

test('zip CLI uses Git root and walker selection, including authored Laoban configuration',async t=>{
    const root=await mkdtemp(join(tmpdir(),'laoban-cli-'));t.after(()=>rm(root,{recursive:true,force:true}));
    execFileSync('git',['init','-q',root]);
    await mkdir(join(root,'modules'));await mkdir(join(root,'.laoban'));
    await writeFile(join(root,'.gitignore'),'*.zip\n*.log\n');
    await writeFile(join(root,'.laobanKeep'),'/.laoban/laoban.yaml\n');
    await writeFile(join(root,'.laoban','laoban.yaml'),'name: sample\n');
    await writeFile(join(root,'.laoban','config.yaml'),'private');
    await writeFile(join(root,'modules','a.ts'),'export {}');
    await writeFile(join(root,'modules','private.log'),'not included');
    const cli=fileURLToPath(new URL('../src/index.ts',import.meta.url));
    const first=execFileSync(process.execPath,[...sourcePreload,cli,'zip','--directory',join(root,'modules')],{encoding:'utf8'}).trim();
    const second=execFileSync(process.execPath,[...sourcePreload,cli,'zip'],{cwd:join(root,'modules'),encoding:'utf8'}).trim();
    assert.match(basename(first),/-001\.zip$/);assert.match(basename(second),/-002\.zip$/);
    const archive=unzipSync(await readFile(second));
    assert.deepEqual(Object.keys(archive).sort(),['.gitignore','.laoban/laoban.yaml','.laobanKeep','modules/a.ts'].sort());
    assert.equal(Buffer.from(archive['modules/a.ts']).toString(),'export {}');
});

test('actual ZIP reports metrics and profile; focus independent of enablement and position', async t => {
    const root=await mkdtemp(join(tmpdir(),'laoban-observed-'));t.after(()=>rm(root,{recursive:true,force:true}));
    execFileSync('git',['init','-q',root]);
    await writeFile(join(root,'.gitignore'),'*.zip\n*.log\n');
    await writeFile(join(root,'a.txt'),'include');
    await writeFile(join(root,'b.log'),'ignore');
    const cli=fileURLToPath(new URL('../src/index.ts',import.meta.url));
    const run=(...args)=>spawnSync(process.execPath,[...sourcePreload,cli,...args],{cwd:root,encoding:'utf8'});
    const all=run('--metrics','zip','--profile','--debug');
    assert.equal(all.status,0,all.stderr);assert.match(all.stdout,/\[zip\]/);assert.match(all.stdout,/\[files\]/);
    assert.match(all.stdout,/zip: 1\n/);assert.match(all.stdout,/zip.files.zipped: 2\n/);assert.match(all.stdout,/files.ignored: 1\n/);
    for(const label of ['zip.total','zip.write','files.walk','files.read','files.read.file'])assert.ok(all.stdout.includes(label),label);
    const files=run('zip','--metrics','--profile','--debug','--focus','laoban:files');
    assert.equal(files.status,0,files.stderr);assert.match(files.stdout,/\[files\]/);assert.doesNotMatch(files.stdout,/\[zip\]|zip.files.zipped|zip.total|zip.write/);
    const zip=run('--focus','zip','zip','--metrics','--profile');
    assert.equal(zip.status,0,zip.stderr);assert.match(zip.stdout,/zip.files.zipped: 2/);assert.doesNotMatch(zip.stdout,/files\.walk|files\.ignored|\[zip\]/);
    const quiet=run('zip','--focus','files');assert.equal(quiet.status,0);assert.match(quiet.stdout.trim(),/\.zip$/);assert.equal(quiet.stdout.trim().split('\n').length,1);
});

test('ZIP failure is not swallowed and still reports attempt, failure and duration', async t => {
    const root=await mkdtemp(join(tmpdir(),'laoban-no-git-'));t.after(()=>rm(root,{recursive:true,force:true}));
    const cli=fileURLToPath(new URL('../src/index.ts',import.meta.url));
    const result=spawnSync(process.execPath,[...sourcePreload,cli,'zip','--directory',join(root,'does-not-exist'),'--metrics','--profile'],{encoding:'utf8'});
    assert.notEqual(result.status,0);assert.ok(result.stderr);assert.match(result.stdout,/zip: 1\n/);assert.match(result.stdout,/zip.failure: 1\n/);assert.match(result.stdout,/zip.total/);assert.doesNotMatch(result.stdout,/zip.files.zipped/);
});
