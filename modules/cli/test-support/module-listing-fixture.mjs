// Shared fixtures for the module-listing integration test files.
import {createRequire} from 'node:module';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtemp,mkdir,writeFile,rm,realpath} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';

const sourcePreload=['--conditions=development',createRequire(import.meta.url).resolve('ts-node/dist/bin.js'),'--transpile-only','--project',fileURLToPath(new URL('../../../tsconfig.json',import.meta.url))];
const require=createRequire(import.meta.url);
const {memoryCli,memoryCommand,invokeMemoryAction}=require('@laoban/cli-transport');
const {newMemoryOutput}=require('@laoban/observability');
const {registerCommands}=require('../src/commands');
const {parseModule}=require('@laoban/module-discovery');
const {valueOrThrow}=require('@laoban/errors');
const cli=fileURLToPath(new URL('../src/index.ts',import.meta.url));
const run=(cwd,...args)=>spawnSync(process.execPath,[...sourcePreload,cli,...args],{cwd,encoding:'utf8'});
const json=result=>{assert.equal(result.status,0,result.stderr);return JSON.parse(result.stdout)};
async function fixture(t){
    const root=await mkdtemp(join(tmpdir(),'laoban-cli-listing-'));t.after(()=>rm(root,{recursive:true,force:true}));
    const project=join(root,'project with spaces');
    const write=async(relative,text)=>{const f=join(project,relative);await mkdir(dirname(f),{recursive:true});await writeFile(f,text)};
    await write('.laoban/laoban.yaml','name: main-project\ndescription: Root example');
    await write('.laoban/components.yaml','example: {description: Root component}\nunused: {}');
    await write('modules/hello/module.laoban.yaml','name: hello\nlanguage: typescript\ncomponent: example\ndescription: Hello module');
    await write('demos/nested/.laoban/laoban.yaml','name: nested');
    await write('demos/nested/module.laoban.yaml','name: nested-module\ncomponent: nested-component\nlanguage: java');
    const deep=join(project,'modules','hello','src');await mkdir(deep);
    return {root,project,deep,write};
}

export {memoryCli, memoryCommand, invokeMemoryAction, newMemoryOutput, registerCommands, parseModule, valueOrThrow, run, json, fixture};
