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
        const thread=singleTrailer(footer,'Development-Thread'),change=singleTrailer(footer,'Change-Id'),attempt=singleTrailer(footer,'Change-Attempt');
        return id(thread)&&id(change)&&typeof attempt==='string'&&/^[1-9]\d*$/.test(attempt)&&positive(Number(attempt))&&
            logicalKey({thread:{id:thread},change:{id:change}})!==logicalKey(m)&&footer.includes('Supersedes: '+logicalKey(m));
    });
}

export const subject=(text:string)=>text.trim().split(/\r?\n/)[0]??'';

const trailerValues=(footer:readonly string[],name:string)=>footer.filter(line=>line.startsWith(name+': ')).map(line=>line.slice(name.length+2));
const singleTrailer=(footer:readonly string[],name:string)=>{
    const values=trailerValues(footer,name);
    return values.length===1?values[0]:undefined;
};

/** The authored message excludes only an actual delivery trailer paragraph. */
export function deliveryCommitDetails(raw:string){
    const message=raw.replace(/\r\n/g,'\n').trim(),footer=commitTrailers(message);
    const thread=singleTrailer(footer,'Development-Thread'),change=singleTrailer(footer,'Change-Id');
    const attempt=Number(singleTrailer(footer,'Change-Attempt'));
    if(!id(thread)||!id(change)||!positive(attempt))return undefined;
    const patchNumber=Number(singleTrailer(footer,'Patch-Number'));
    const filename=singleTrailer(footer,'Delivery-Zip');
    const end=message.lastIndexOf(footer.join('\n'));
    const supersedes=trailerValues(footer,'Supersedes'),resolves=trailerValues(footer,'Resolves');
    return {...(positive(patchNumber)?{patchNumber}:{}),...(nonblank(filename)?{filename}:{}),
        ...(supersedes.length?{supersedes}:{}),...(resolves.length?{resolves}:{}),
        thread,change,attempt,key:thread+'/'+change,message:end>=0?message.slice(0,end).trim():message};
}
