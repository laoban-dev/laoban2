import {isDocumentObject} from '@laoban/config-discovery';
import type {LocalFileAccess} from '@laoban/config-discovery';
import {isGitSnapshot} from '@laoban/module-discovery/local';
import type {GitSnapshot} from '@laoban/module-discovery/local';
import {readSessionInvocation} from '@laoban/session';

export function invocationGit(invocation:unknown):GitSnapshot|undefined{
    if(!isDocumentObject(invocation))return undefined;
    const metadata=invocation.metadata;
    const git=isDocumentObject(metadata)?metadata.git:invocation.git;
    return isGitSnapshot(git)?git:undefined;
}
/** The historical display is based only on the saved invocation, never Git.
 * Read both the new metadata shape and the previous invocation.git field. */
export async function readSessionGit(files:LocalFileAccess,root:string,session:string):Promise<GitSnapshot|undefined>{
    return invocationGit(await readSessionInvocation({inspect:files.inspectEntry??files.inspect,readBytes:files.readBytes},root,session));
}
export function formatGitSnapshot(git:GitSnapshot):string{
    if(git.kind==='unavailable')return 'Git: unavailable';
    const subject=git.commitMessage?.split(/\r?\n/,1)[0]?.replace(/[\u0000-\u001f\u007f-\u009f]/g,' ')??'';
    return 'Git: '+(git.commitSha?.slice(0,12)??'(no commit)')+(git.dirty?' [dirty]':'')+(subject?' — '+subject:'');
}
