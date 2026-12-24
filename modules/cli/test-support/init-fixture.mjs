// Shared fixtures for the init integration test files.
import {createRequire} from 'node:module';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,readFile,writeFile,rm,readdir,stat} from 'node:fs/promises';
import {tmpdir,availableParallelism} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';

const sourcePreload=['--conditions=development',createRequire(import.meta.url).resolve('ts-node/dist/bin.js'),'--transpile-only','--project',fileURLToPath(new URL('../../../tsconfig.json',import.meta.url))];
const cli=fileURLToPath(new URL('../src/index.ts',import.meta.url));
async function fixture(t){
    const root=await mkdtemp(join(tmpdir(),'laoban-init-cli-'));t.after(()=>rm(root,{recursive:true,force:true}));
    const run=(...args)=>spawnSync(process.execPath,[...sourcePreload,cli,...args],{cwd:root,encoding:'utf8',timeout:60000});
    const success=(...args)=>{const result=run(...args);assert.equal(result.status,0,result.stderr||result.error?.message);return result.stdout;};
    return {root,run,success};
}

export {fixture};
