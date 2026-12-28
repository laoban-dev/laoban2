import {mkdtemp,readdir,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

const commands=new Set('add apply archive branch bundle cat-file checkout clone commit config diff diff-index fetch for-each-ref hash-object init log ls-files ls-tree merge-base merge-file patch-id read-tree reset restore rev-list rev-parse show status symbolic-ref tag update-index update-ref version worktree write-tree'.split(' '));
const object=(value:unknown):value is Record<string,unknown>=>typeof value==='object'&&value!==null&&!Array.isArray(value);
export interface GitProcessProfile {samples:Record<string,number[]>;incomplete:number}

/** Trace2 writes one event stream per process. Retain only bounded operation
 * names and completed process durations, never arguments or paths. */
export function parseGitProcessTrace(text:string):GitProcessProfile{
    let started=false,operation='other',elapsed:number|undefined,invalid=false;
    for(const line of text.split(/\r?\n/)){
        if(!line.trim())continue;
        let event:unknown;
        try{event=JSON.parse(line);}catch{invalid=true;continue;}
        if(!object(event)){invalid=true;continue;}
        if(event.event==='start'){if(started)invalid=true;started=true;}
        if(event.event==='cmd_name'&&typeof event.name==='string'&&commands.has(event.name))operation=event.name;
        if(event.event==='exit'){
            const ns=typeof event.t_abs==='number'?Math.round(event.t_abs*1e9):-1;
            if(elapsed!==undefined||!Number.isSafeInteger(ns)||ns<0)invalid=true;
            else elapsed=ns;
        }
    }
    if(!started||elapsed===undefined||invalid)return {samples:{},incomplete:1};
    return {samples:{['git.'+operation]:[elapsed]},incomplete:0};
}
async function collect(directory:string):Promise<GitProcessProfile>{
    const result:GitProcessProfile={samples:{},incomplete:0};
    for(const file of await readdir(directory,{withFileTypes:true})){
        if(!file.isFile()||file.name==='git-trace2-discard'){result.incomplete++;continue;}
        try{
            const profile=parseGitProcessTrace(await readFile(join(directory,file.name),'utf8'));
            for(const [name,values] of Object.entries(profile.samples))(result.samples[name]??=[]).push(...values);
            result.incomplete+=profile.incomplete;
        }catch{result.incomplete++;}
    }
    return result;
}

/** A private, per-command Trace2 directory, inherited by descendants.
 * Failures to collect diagnostics never change the primary command outcome. */
export async function profileGitProcesses<T>(work:(env:Readonly<Record<string,string>>)=>Promise<T>,
    report:(profile:GitProcessProfile)=>void):Promise<T>{
    let directory:string;
    try{directory=await mkdtemp(join(tmpdir(),'laoban-git-profile-'));}
    catch{report({samples:{},incomplete:1});return work({});}
    try{return await work({GIT_TRACE2_EVENT:directory});}
    finally{
        let profile:GitProcessProfile;
        try{profile=await collect(directory);}catch{profile={samples:{},incomplete:1};}
        try{await rm(directory,{recursive:true,force:true});}catch{profile.incomplete++;}
        report(profile);
    }
}
