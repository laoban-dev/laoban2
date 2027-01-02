import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {mkdir,mkdtemp,lstat,realpath,rm} from 'node:fs/promises';
import {join,relative,isAbsolute} from 'node:path';
import type {RenameFile} from '@laoban/filesystem';
import {validVersion} from '@laoban/manager';
import type {Machine} from './config';
import {missing,readJson} from './files';
const exec=promisify(execFile);
const root=(m:Machine)=>join(m.root,'releases');
const directory=(m:Machine,v:string)=>{if(!validVersion(v))throw Error('Expected exact Laoban version');return join(root(m),v);};
async function checkedExecutable(packageRoot:string,bin:string):Promise<string>{
    const entry=await realpath(join(packageRoot,bin)),base=await realpath(packageRoot),rel=relative(base,entry);
    if(!rel||rel.startsWith('..')||isAbsolute(rel)||!(await lstat(entry)).isFile())throw Error('Invalid Laoban executable path');
    return entry;
}
async function packageEntry(folder:string,version:string):Promise<string>{
    const packageRoot=join(folder,'node_modules','laoban');
    const manifest=await readJson<{name:string;version:string;bin?:string|Record<string,string>}>(join(packageRoot,'package.json'));
    if(!manifest||manifest.name!=='laoban'||manifest.version!==version)throw Error('Installed Laoban version does not match '+version);
    const bin=typeof manifest.bin==='string'?manifest.bin:manifest.bin?.laoban;
    if(!bin||isAbsolute(bin))throw Error('Missing Laoban package executable');
    return checkedExecutable(packageRoot,bin);
}
export const releaseEntry=(m:Machine,v:string)=>packageEntry(directory(m,v),v);
export async function stageRelease(m:Machine,version:string,rename:RenameFile):Promise<void>{
    const target=directory(m,version);
    try{await lstat(target);await releaseEntry(m,version);return;}catch(e){if(!missing(e))throw e;}
    await mkdir(root(m),{recursive:true});
    const temp=await mkdtemp(join(root(m),'.stage-'));
    try{
        // Package name and registry are fixed, version strictly validated.
        // No shell, package lifecycle scripts, arbitrary registry or remote executable.
        await exec(m.node,[m.npmCli,'install','--prefix',temp,'--registry=https://registry.npmjs.org/','--ignore-scripts',
            '--no-audit','--no-fund','--prefer-online','--save-exact','laoban@'+version],{timeout:600_000,windowsHide:true,maxBuffer:4*1024*1024});
        await packageEntry(temp,version);
        await rename(temp,target);
    }finally{await rm(temp,{recursive:true,force:true});}
}
