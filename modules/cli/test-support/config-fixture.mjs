// Shared fixtures for the config integration test files.
import {createRequire} from 'node:module';
import assert from 'node:assert/strict'
import {runCli} from './cli-fixture.mjs';
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join,dirname,resolve} from 'node:path'

const require=createRequire(import.meta.url);
const {registerCommands}=require('../src/commands');
const {memoryCommand,memoryCli,invokeMemoryAction}=require('@laoban/cli-transport');
const {newMemoryOutput}=require('@laoban/observability');
const run=(cwd,...args)=>runCli(cwd,['config',...args]);
const json=result=>{assert.equal(result.status,0,result.stderr);return JSON.parse(result.stdout)}
const fixture=async t=>{
    const root=await mkdtemp(join(tmpdir(),'laoban-config-cli-'));t.after(()=>rm(root,{recursive:true,force:true}))
    const write=async(name,v)=>{const path=join(root,name);await mkdir(dirname(path),{recursive:true});await writeFile(path,JSON.stringify(v))}
    await write('.laoban/laoban.yaml',{parents:['common','lang']})
    await write('.laoban/common.yaml',{scripts:{compile:{description:'Compile'}}})
    await write('.laoban/lang.yaml',{parents:['common'],inheritedBy:{value:'${language}',equals:'typescript'},scripts:{compile:'pnpm run build'}})
    const deep=join(root,'modules','a');await mkdir(deep,{recursive:true})
    await write('modules/a/context.json',{language:'typescript'})
    return {root,deep,write}
}

export {registerCommands, memoryCommand, memoryCli, invokeMemoryAction, newMemoryOutput, run, json, fixture};
