import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import type {ChangeSet} from './impact';
const execute=promisify(execFile);

/** No shell, no text splitting on whitespace, and no index mutation.
 * Both rename endpoints count (Git emits delete/add with --no-renames). */
export async function localGitChanges(directory:string):Promise<ChangeSet>{
    const git=async(...args:string[])=>(await execute('git',['--no-optional-locks','-C',directory,...args],
        {encoding:'utf8',maxBuffer:32*1024*1024,windowsHide:true})).stdout;
    const paths=(text:string)=>text.split('\0').filter(Boolean);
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
        return {kind:'all',reason:'Git baseline unavailable; validating all modules'};
    }
}
