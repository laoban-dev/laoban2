import {isDocumentObject} from '@laoban/config-discovery';
import type {SessionDataAccess} from './session-history';
import {isGitSnapshot} from '@laoban/module-discovery';
import type {GitSnapshot} from '@laoban/module-discovery';

export function invocationGit(invocation:unknown):GitSnapshot|undefined{
    if(!isDocumentObject(invocation))return undefined;
    const metadata=invocation.metadata;
    const git=isDocumentObject(metadata)?metadata.git:invocation.git;
    return isGitSnapshot(git)?git:undefined;
}
/** The historical display is based only on the saved invocation, never Git.
 * Read both the new metadata shape and the previous invocation.git field. */
export async function readSessionGit(data:SessionDataAccess,root:string,session:string):Promise<GitSnapshot|undefined>{
    return invocationGit(await data.invocation(root,session));
}
