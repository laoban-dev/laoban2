import {isDocumentObject} from '@laoban/config-discovery';
import {sha,nonblank} from './validation';

export interface VerificationBatch {
    revision:string;
    session:string;
    members:readonly {revision:string;filename:string;session:string}[];
}
export function readVerificationBatch(raw:unknown):VerificationBatch|undefined {
    if(!isDocumentObject(raw)||!sha(raw.revision)||!nonblank(raw.session)||!Array.isArray(raw.members)||raw.members.length<2)return;
    const members:VerificationBatch['members'][number][]=[];
    for(const m of raw.members){
        if(!isDocumentObject(m)||!sha(m.revision)||!nonblank(m.filename)||!nonblank(m.session))return;
        members.push({revision:m.revision,filename:m.filename,session:m.session});
    }
    if(!members.some(m=>m.revision===raw.revision&&m.session===raw.session))return;
    return {revision:raw.revision,session:raw.session,members};
}
export function batchLabel(batch:VerificationBatch,session:string,numbers?:ReadonlyMap<string,number>):string {
    const others=batch.members.filter(m=>m.session!==session);
    if(!numbers)return 'included with '+others.map(m=>m.filename).join(', ');
    const known=others.flatMap(m=>{const n=numbers.get(m.session);return n===undefined?[]:['#'+n];});
    const unknown=others.length-known.length;
    const visible=known.slice(0,3);
    const remaining=unknown+known.length-visible.length;
    return 'shared with '+[...visible,...(remaining?[remaining+' more']:[])].join(', ');
}
