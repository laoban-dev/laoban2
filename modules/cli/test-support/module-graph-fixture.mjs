// Shared fixtures for the module-graph integration test files.
import {createRequire} from 'node:module';
import assert from 'node:assert/strict'
import {runCli} from './cli-fixture.mjs';
import {mkdtemp,mkdir,writeFile,rm,realpath} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join,dirname} from 'node:path'

const require=createRequire(import.meta.url);
const {memoryCli,memoryCommand,invokeMemoryAction}=require('@laoban/cli-transport');
const {newMemoryOutput}=require('@laoban/observability');
const {parseModule}=require('@laoban/module-discovery');
const {valueOrThrow}=require('@laoban/errors');
const {registerCommands}=require('../src/commands');
const run=(cwd,...args)=>runCli(cwd,['admin','module-graph',...args]);
const json=result=>{assert.equal(result.status,0,result.stderr);return JSON.parse(result.stdout)}
const lib='name: lib\nlanguage: haskell\ncomponent: library\nlinks: [base]\n'
async function fixture(t){
    const root=await mkdtemp(join(tmpdir(),'laoban-module-graph-'));t.after(()=>rm(root,{recursive:true,force:true}))
    const project=join(root,'workspace with spaces')
    const write=async(relative,text)=>{const path=join(project,relative);await mkdir(dirname(path),{recursive:true});await writeFile(path,text)}
    await write('.laoban/laoban.yaml','name: workspace')
    await write('app/module.laoban.yaml','name: app\nlanguage: typescript\ncomponent: client\ndescription: Application\nlinks: [lib, lib]\ndevLinks: [base, lib]\npeerLinks: [lib]')
    await write('lib/module.laoban.yaml',lib)
    await write('module.laoban.yaml','name: base')
    await write('orphan/module.laoban.yaml','name: orphan')
    await write('child/.laoban/laoban.yaml','name: child')
    await write('child/module.laoban.yaml','name: ignored-child')
    const deep=join(project,'app','src');await mkdir(deep,{recursive:true})
    return {root,project,deep,write}
}

export {memoryCli, memoryCommand, invokeMemoryAction, newMemoryOutput, parseModule, valueOrThrow, registerCommands, run, json, lib, fixture};
