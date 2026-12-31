import {logicalKey} from './manifest';
import type {ChangeManifest} from './manifest';
import {id,positive,nonblank} from './validation';

export function validateCommitMessage(raw:string):string {
    const result=raw.replace(/\r\n/g,'\n').trim();
    if(!result||result.length>32768||/[\x00-\x08\x0b-\x1f\x7f]/.test(result)||
       /^[ \t]*(Development-Thread|Change-Id|Change-Attempt|Supersedes|Resolves|Patch-Number|Delivery-Zip):/im.test(result))
        throw Error('Invalid commit.txt: supply a non-empty commit message without reserved delivery trailers');
    return result;
}
export interface CommitIntent {readonly manifest:ChangeManifest;readonly message:string}
export interface DeliveryProvenance {readonly patchNumber:number;readonly filename:string}
export function commitMessage(pkg:CommitIntent, provenance?:DeliveryProvenance):string{
    if(provenance&&(!positive(provenance.patchNumber)||!nonblank(provenance.filename)||/[\\/]/.test(provenance.filename)))throw Error('Invalid delivery provenance');
    const {thread,change}=pkg.manifest;
    return validateCommitMessage(pkg.message)+'\n\nDevelopment-Thread: '+thread.id+'\nChange-Id: '+change.id+'\nChange-Attempt: '+change.attempt+'\n'+
        (provenance?'Patch-Number: '+provenance.patchNumber+'\nDelivery-Zip: '+provenance.filename+'\n':'')+
        (pkg.manifest.supersedes??[]).map(key=>'Supersedes: '+key+'\n').join('')+
        (pkg.manifest.resolves??[]).map(r=>'Resolves: '+r.number+' '+r.session+' '+r.key+'\n').join('');
}
export const commitTrailers=(raw:string)=>raw.trim().split(/\r?\n\s*\r?\n/).at(-1)?.split(/\r?\n/)??[];
export function containsChange(messages:readonly string[],m:ChangeManifest):boolean {
    return messages.some(raw=>{
        const footer=commitTrailers(raw);
        return footer.includes('Development-Thread: '+m.thread.id)&&footer.includes('Change-Id: '+m.change.id);
    });
}
// Supersession is explicit delivery metadata, not a subject/body match.
// It names a logical change (all attempts) in this repository's project.
export function containsSupersession(messages:readonly string[],m:ChangeManifest):boolean {
    return messages.some(raw=>{
        const footer=commitTrailers(raw);
        const trailer=(name:string)=>{
            const lines=footer.filter(line=>line.startsWith(name+': '));
            return lines.length===1?lines[0]!.slice(name.length+2):undefined;
        };
        const thread=trailer('Development-Thread'),change=trailer('Change-Id'),attempt=trailer('Change-Attempt');
        return id(thread)&&id(change)&&typeof attempt==='string'&&/^[1-9]\d*$/.test(attempt)&&positive(Number(attempt))&&
            logicalKey({thread:{id:thread},change:{id:change}})!==logicalKey(m)&&footer.includes('Supersedes: '+logicalKey(m));
    });
}

export const subject=(text:string)=>text.trim().split(/\r?\n/)[0]??'';

/** The authored message excludes only an actual delivery trailer paragraph. */
export function deliveryCommitDetails(raw:string){
    const footer=commitTrailers(raw);
    const thread=footer.find(line=>line.startsWith('Development-Thread: '))?.slice('Development-Thread: '.length);
    const change=footer.find(line=>line.startsWith('Change-Id: '))?.slice('Change-Id: '.length);
    const attempt=Number(footer.find(line=>line.startsWith('Change-Attempt: '))?.slice('Change-Attempt: '.length));
    if(!id(thread)||!id(change)||!positive(attempt))return undefined;
    const patchNumber=Number(footer.find(line=>line.startsWith('Patch-Number: '))?.slice(14));
    const filename=footer.find(line=>line.startsWith('Delivery-Zip: '))?.slice(14);
    const end=raw.trim().lastIndexOf(footer.join('\n'));
    return {...(positive(patchNumber)&&nonblank(filename)?{patchNumber,filename}:{}),thread,change,attempt,key:thread+'/'+change,message:end>=0?raw.slice(0,end).trim():raw.trim()};
}
