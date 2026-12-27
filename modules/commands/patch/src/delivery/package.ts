import {parseManifest} from './manifest';
import {validateCommitMessage} from './commit-trailers';
import type {CommitIntent} from './commit-trailers';

export interface Package extends CommitIntent {readonly path:string;readonly patch:Uint8Array}
export const decodeUtf8=(bytes:Uint8Array)=>new TextDecoder('utf-8',{fatal:true}).decode(bytes);
export interface Member {readonly path:string;readonly bytes:Uint8Array}
export interface Handover {readonly members:readonly Member[];readonly sessionId?:string}
export function parsePackage(path:string,files:readonly Member[],parse:(file:string,bytes:Uint8Array)=>unknown):Package|undefined{
    if(!files.some(f=>f.path==='change.yaml'))return undefined; // ordinary review ZIP
    if(files.length!==3||new Set(files.map(f=>f.path)).size!==3||!['change.yaml','change.patch','commit.txt'].every(n=>files.some(f=>f.path===n)))
        throw Error('Delivery ZIP must contain exactly change.yaml, change.patch and commit.txt');
    const bytes=(name:string)=>files.find(f=>f.path===name)!.bytes;
    const patch=bytes('change.patch');
    if(!patch.length)throw Error('Empty change.patch');
    return {path,manifest:parseManifest(parse(path+':change.yaml',bytes('change.yaml'))),patch,message:validateCommitMessage(decodeUtf8(bytes('commit.txt')))};
}

export const handoverMember=(name:string,text:string):Member=>({path:'.laoban/handover/'+name,bytes:new TextEncoder().encode(text)});
