import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {realpath} from 'node:fs/promises';
import type {ChangeSet,GitSnapshot} from '@laoban/module-discovery';
const execute=promisify(execFile);
const gitAt=(directory:string)=>async(...args:string[])=>(await execute('git',['--no-optional-locks','-C',directory,...args],
    {encoding:'utf8',maxBuffer:32*1024*1024,windowsHide:true})).stdout;
const paths=(text:string)=>text.split('\0').filter(Boolean);

/** Repository-wide, not a make baseline. Porcelain v1 is root-relative even
 * from a nested workspace. Disable rename detection to record both endpoints. */
export async function localGitSnapshot(directory:string):Promise<GitSnapshot>{
    const git=gitAt(directory);
    try{
        const status=await git('status','--porcelain=v1','-z','--untracked-files=all','--no-renames','--ignore-submodules=none');
        const changedFiles=[...new Set(paths(status).map(entry=>{
            if(!/^[ MADRCU?!T]{2} /.test(entry)||entry.length<4)throw Error('Invalid Git status entry');
            return entry.slice(3);
        }))].sort();
        let commitSha:string|null;
        try{commitSha=(await git('rev-parse','--verify','--quiet','HEAD')).trim();}
        catch(e){if((e as {code?:unknown}).code!==1)throw e;commitSha=null;}
        if(commitSha!==null&&!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(commitSha))throw Error('Invalid Git commit identity');
        // Read by the captured SHA, not HEAD again, and retain the whole message.
        const commitMessage=commitSha===null?null:await git('show','--no-patch','--no-notes','--no-show-signature','--format=format:%B',commitSha);
        return {kind:'repository',commitSha,commitMessage,dirty:changedFiles.length>0,changedFiles};
    }catch{
        // Git is optional for script execution. Unknown must not mean clean.
        return {kind:'unavailable',reason:'Git snapshot unavailable'};
    }
}

/** No shell, no text splitting on whitespace, and no index mutation.
 * Both rename endpoints count (Git emits delete/add with --no-renames). */
export async function localGitChanges(directory:string):Promise<ChangeSet>{
    const git=gitAt(directory);
    const diff=['diff','--relative','--name-only','-z','--no-renames','--no-ext-diff'];
    try {
        if((await git('rev-parse','--is-inside-work-tree')).trim()!=='true')
            return {kind:'all',reason:'Not a Git working tree'};
        await git('rev-parse','--verify','HEAD');
        const dirty=[...new Set([
            ...paths(await git(...diff,'--cached','HEAD','--','.')),
            ...paths(await git(...diff,'--','.')),
            ...paths(await git('ls-files','--others','--exclude-standard','-z','--','.'))
        ])].sort();
        if(dirty.length)return {kind:'paths',baseline:'working-tree',paths:dirty};
        await git('rev-parse','--verify','HEAD^');
        return {kind:'paths',baseline:'last-commit',paths:paths(await git(...diff,'HEAD^','HEAD','--','.')).sort()};
    } catch {
        // Missing Git, unborn/initial commit, shallow history or inaccessible
        // repository: full validation is safer than assuming no changes.
        return {kind:'all',reason:'Git baseline unavailable'};
    }
}

const run = promisify(execFile);
export async function gitProjectRoot(directory: string): Promise<string> {
    const {stdout} = await run('git', ['-C', directory, 'rev-parse', '--show-toplevel']);
    return realpath(stdout.replace(/\r?\n$/, ''));
}

export * from "./delivery";
