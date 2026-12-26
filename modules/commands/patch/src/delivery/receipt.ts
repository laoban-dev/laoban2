import {parseManifest} from './manifest';
import {validateCommitMessage} from './commit-trailers';
import type {CommitIntent} from './commit-trailers';
import {exact,nonblank,sha} from './validation';

export interface Receipt extends CommitIntent {readonly version:1;readonly path:string;
    readonly head:string;readonly tree:string;readonly phase:'applied'|'verified'}
export function parseReceipt(raw:unknown):Receipt|undefined{
    if(raw===undefined)return undefined;
    if(!exact(raw,['version','manifest','path','message','head','tree','phase'])||raw.version!==1||!nonblank(raw.path)||
        typeof raw.message!=='string'||!sha(raw.head)||!sha(raw.tree)||!['applied','verified'].includes(raw.phase as string))
        throw Error('Invalid pending delivery receipt; inspect Git state before recovery');
    return {version:1,manifest:parseManifest(raw.manifest),path:raw.path,message:validateCommitMessage(raw.message),head:raw.head,tree:raw.tree,phase:raw.phase as Receipt['phase']};
}
