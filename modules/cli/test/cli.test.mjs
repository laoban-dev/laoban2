import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
test("compiled CLI starts", () => {
  const cli = fileURLToPath(new URL("../dist/index.js", import.meta.url));
  assert.equal(execFileSync(process.execPath, [cli], {encoding: "utf8"}).trim(), "Laoban 2 — TypeScript bootstrap");
});

import {mkdtemp, writeFile, mkdir, readFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join, basename} from 'node:path';
import {unzipSync} from 'fflate';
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
    const cli=fileURLToPath(new URL('../dist/index.js',import.meta.url));
    const first=execFileSync(process.execPath,[cli,'zip','--directory',join(root,'modules')],{encoding:'utf8'}).trim();
    const second=execFileSync(process.execPath,[cli,'zip'],{cwd:join(root,'modules'),encoding:'utf8'}).trim();
    assert.match(basename(first),/-001\.zip$/);assert.match(basename(second),/-002\.zip$/);
    const archive=unzipSync(await readFile(second));
    assert.deepEqual(Object.keys(archive).sort(),['.gitignore','.laoban/laoban.yaml','.laobanKeep','modules/a.ts'].sort());
    assert.equal(Buffer.from(archive['modules/a.ts']).toString(),'export {}');
});
