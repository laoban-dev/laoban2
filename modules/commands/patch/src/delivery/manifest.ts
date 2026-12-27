import {sha,id,nonblank,exact,positive} from './validation';

export interface ChangeManifest {
    readonly version:1;readonly project:string;readonly baseRevision:string|null;readonly baseSnapshot?:string;
    readonly thread:{readonly id:string;readonly title:string};
    readonly change:{readonly id:string;readonly attempt:number};
    readonly supersedes?:readonly string[];
    readonly resolves?:readonly ResolutionReference[];
}
/** A short number is for the human; the session and logical key identify the
 * exact failure even when a number is reused after history retention. */
export interface ResolutionReference {readonly number:number;readonly session:string;readonly key:string}

export const resolutionIdentity=(r:ResolutionReference)=>JSON.stringify([r.session,r.key,r.number]);

export const logicalKey=(m:{readonly thread:{readonly id:string};readonly change:{readonly id:string}})=>m.thread.id+'/'+m.change.id;
const validChangeKey=(key:unknown):key is string=>typeof key==='string'&&key.split('/').length===2&&key.split('/').every(id);
export function parseManifest(raw:unknown):ChangeManifest {
    if(!exact(raw,['version','project','baseRevision','baseSnapshot','thread','change','supersedes','resolves'])||raw.version!==1||!nonblank(raw.project)||
       !(sha(raw.baseRevision)||raw.baseRevision===null&&nonblank(raw.baseSnapshot))||
       (raw.baseSnapshot!==undefined&&!nonblank(raw.baseSnapshot))||
       !exact(raw.thread,['id','title'])||!id(raw.thread.id)||!nonblank(raw.thread.title)||
       !exact(raw.change,['id','attempt'])||!id(raw.change.id)||!positive(raw.change.attempt))
        throw Error('Invalid change.yaml: expected version 1, project, baseRevision (or null with baseSnapshot), thread id/title and change id/attempt');
    const supersedes=raw.supersedes;
    if(supersedes!==undefined&&(!Array.isArray(supersedes)||!supersedes.every(validChangeKey)||
        new Set(supersedes).size!==supersedes.length||supersedes.includes(logicalKey({thread:{id:raw.thread.id},change:{id:raw.change.id}}))))
        throw Error('Invalid change.yaml supersedes: expected unique thread/change IDs, excluding this change');
    const sessionId=(x:unknown):x is string=>typeof x==='string'&&/^\d{4}-\d{2}-\d{2}-\d+-[a-z0-9-]+$/.test(x);
    const reference=(x:unknown):x is ResolutionReference=>exact(x,['number','session','key'])&&positive(x.number)&&sessionId(x.session)&&
        (validChangeKey(x.key)||typeof x.key==='string'&&x.key.startsWith('session:')&&sessionId(x.key.slice(8)));
    const resolves=raw.resolves;
    if(resolves!==undefined&&(!Array.isArray(resolves)||!resolves.every(reference)||new Set(resolves.map(r=>JSON.stringify([r.session,r.key]))).size!==resolves.length))
        throw Error('Invalid change.yaml resolves: expected unique failed-delivery references with number, session and key');
    return {version:1,project:raw.project,baseRevision:raw.baseRevision as string|null,
        ...(typeof raw.baseSnapshot==='string'?{baseSnapshot:raw.baseSnapshot}:{}),
        thread:{id:raw.thread.id,title:raw.thread.title},change:{id:raw.change.id,attempt:raw.change.attempt},
        ...(Array.isArray(supersedes)?{supersedes:[...supersedes].sort()}: {}),
        ...(Array.isArray(resolves)?{resolves:[...resolves].sort((a,b)=>a.session.localeCompare(b.session)||a.key.localeCompare(b.key)||a.number-b.number).map(r=>({number:r.number,session:r.session,key:r.key}))}:{})};
}

export const sameLogicalChange=(a:ChangeManifest,b:ChangeManifest)=>a.project===b.project&&a.thread.id===b.thread.id&&a.change.id===b.change.id;
