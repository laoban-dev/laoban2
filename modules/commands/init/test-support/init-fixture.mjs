// Shared fixtures for the init integration test files.
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,readFile,writeFile,rm,readdir,stat} from 'node:fs/promises';
import {tmpdir,availableParallelism} from 'node:os';
import {join} from 'node:path';
import {runCli} from './cli-fixture.mjs';

async function fixture(t){
    const root=await mkdtemp(join(tmpdir(),'laoban-init-cli-'));t.after(()=>rm(root,{recursive:true,force:true}));
    const run=(...args)=>runCli(root,args);
    const success=async(...args)=>{const result=await run(...args);assert.equal(result.status,0,result.stderr||result.error?.message);return result.stdout;};
    return {root,run,success};
}

export {fixture};
