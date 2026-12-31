import {realpath} from 'node:fs/promises';
import type {ChangeSet,GitSnapshot} from '@laoban/module-discovery';
import {gitAt,execute} from './git-process';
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
        // Acquire identity and the full message from the same resolved HEAD.
        // Only probe separately on failure, distinguishing unborn HEAD from
        // a failed read of an existing commit.
        const raw=await git('show','--no-patch','--no-notes','--no-show-signature','--format=format:%H%x00%B','HEAD').catch(async error=>{
            try{await git('rev-parse','--verify','--quiet','HEAD');}
            catch(e){if((e as {code?:unknown}).code===1)return undefined;throw e;}
            throw error;
        });
        let commitSha:string|null=null,commitMessage:string|null=null;
        if(raw!==undefined){
            const separator=raw.indexOf('\0');
            if(separator<0)throw Error('Invalid Git commit information');
            commitSha=raw.slice(0,separator);
            if(!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(commitSha))throw Error('Invalid Git commit identity');
            commitMessage=raw.slice(separator+1);
        }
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
        // Explicit HEAD and HEAD^ operands already fail if the baseline is missing.
        const dirty=[...new Set([
            ...paths(await git(...diff,'--cached','HEAD','--','.')),
            ...paths(await git(...diff,'--','.')),
            ...paths(await git('ls-files','--others','--exclude-standard','-z','--','.'))
        ])].sort();
        if(dirty.length)return {kind:'paths',baseline:'working-tree',paths:dirty};
        return {kind:'paths',baseline:'last-commit',paths:paths(await git(...diff,'HEAD^','HEAD','--','.')).sort()};
    } catch {
        // Missing Git, unborn/initial commit, shallow history or inaccessible
        // repository: full validation is safer than assuming no changes.
        return {kind:'all',reason:'Git baseline unavailable'};
    }
}

const run = execute;
export async function gitProjectRoot(directory: string): Promise<string> {
    const {stdout} = await run('git', ['-C', directory, 'rev-parse', '--show-toplevel']);
    return realpath(stdout.replace(/\r?\n$/, ''));
}

export * from "./delivery";
export * from './worker-bundle';

export * from './impact-source';

export {profileGitProcesses} from './process-profile';

export {nativeOnboardGit} from './onboard';

export {localReleaseTags} from './release-tags';
