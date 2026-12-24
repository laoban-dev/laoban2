// Shared fixtures for the update integration test files.
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,rm,access} from 'node:fs/promises';
import {join,dirname} from 'node:path';
import {tmpdir} from 'node:os';
import {runCli} from './cli-fixture.mjs';
import {createRequire} from 'node:module';

const require=createRequire(import.meta.url);
const {parse}=require('yaml');
const readVersion=async root=>parse(await readFile(join(root,'.laoban/version.yaml'),'utf8'));
const state=(version,alpha=0,beta=0,rc=0)=>({version,alpha,beta,rc});
const run=(cwd,...args)=>runCli(cwd,['update',...args]);
const json=r=>{assert.equal(r.status,0,r.stderr);return JSON.parse(r.stdout);};
async function fixture(t){
    const root=await mkdtemp(join(tmpdir(),'laoban-update-cli-'));t.after(()=>rm(root,{recursive:true,force:true}));
    const write=async(name,data)=>{const p=join(root,name);await mkdir(dirname(p),{recursive:true});await writeFile(p,typeof data==='string'?data:JSON.stringify(data));};
    await write('.laoban/laoban.yaml',{name:'example',templates:{base:'templates/base.yaml'}});
    await write('.laoban/components.yaml',{});
    await write('.laoban/templates/base.yaml',{language:'typescript',files:[{file:'managed',target:'managed.txt',template:'dollarsBrace'},{file:'keep',target:'keep.txt',ownership:'create-if-missing'}],initialise:{whenMissing:'src/index.ts',files:[{file:'starter',target:'src/index.ts',template:'dollarsBrace'}]}});
    await write('.laoban/templates/managed','module: ${moduleName}\n');await write('.laoban/templates/keep','keep');
    await write('.laoban/templates/starter','export const name = ${moduleName|json};\n');
    for(const name of ['a','b'])await write(name+'/module.laoban.yaml',{name,template:'base'});
    await write('legacy/module.laoban.yaml',{name:'legacy',language:'typescript'});
    return {root,write};
}

export {require, parse, readVersion, state, run, json, fixture};
