// Shared fixtures for the module-knowledge integration test files.
import {createRequire} from 'node:module';
import assert from 'node:assert/strict';
import {mkdtemp, mkdir, writeFile, rm, realpath, access} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,dirname,resolve} from 'node:path';
import {runCli} from './cli-fixture.mjs';

const require=createRequire(import.meta.url);
const {memoryCommand,memoryCli,invokeMemoryAction}=require('@laoban/cli-transport');
const {newMemoryOutput}=require('@laoban/observability');
const {loadWorkspace}=require('@laoban/module-discovery');
const {valueOrThrow:ok}=require('@laoban/errors');
const run=(cwd,...args)=>runCli(cwd,['admin',...args]);
const json=result=>{assert.equal(result.status,0,result.stderr);return JSON.parse(result.stdout)};
const marker=s=>'$'+'{'+s+'}';
const slash=path=>path.replace(/\\/g,'/');
async function fixture(t){
    const root=await mkdtemp(join(tmpdir(),'laoban-admin-knowledge-'));t.after(()=>rm(root,{recursive:true,force:true}));
    const write=async(name,value)=>{const p=join(root,name);await mkdir(dirname(p),{recursive:true});await writeFile(p,JSON.stringify(value))};
    await write('.laoban/laoban.yaml',{name:'example-project',description:'Example',parents:['ts','hs'],custom:'full only',scripts:{check:{description:'Check'}}});
    await write('.laoban/components.yaml',{example:{description:'Example component',custom:'full only'}});
    await write('.laoban/ts.yaml',{inheritedBy:{value:marker('language'),equals:'typescript'},properties:{tool:'pnpm'},scripts:{check:'pnpm test',unsafe:{description:'Not executed',script:'file:touch(should-not-exist)'}}});
    await write('.laoban/hs.yaml',{inheritedBy:{value:marker('language'),equals:'haskell'},properties:{tool:'stack'},scripts:{check:'stack test'}});
    await write('a/module.laoban.yaml',{name:'a',language:'typescript',component:'example',demo:true,links:['b']});
    await write('b/module.laoban.yaml',{name:'b',language:'haskell',component:'example'});
    const deep=join(root,'a','src'); await mkdir(deep,{recursive:true});
    return {root,deep,write};
}

export {require, memoryCommand, memoryCli, invokeMemoryAction, newMemoryOutput, loadWorkspace, ok, run, json, slash, fixture};
