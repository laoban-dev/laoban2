import type {DeliveryResult} from '../index';

export interface DeliveryProgressTask {readonly title:string;readonly attempt?:number}

/** Use the allocated session identity, never the session sequence or ZIP name
 * as a patch number. Legacy verification may know only the thread and file. */
export function deliveryProgressLabel(result:DeliveryResult,task?:DeliveryProgressTask):string{
    const title=result.manifest?.thread.title??task?.title??result.patchKey?.split('/')[0]??result.filename??'Delivery';
    const attempt=result.manifest?.change.attempt??task?.attempt;
    return title+(result.patchNumber===undefined?'':' — #'+result.patchNumber)+(attempt===undefined||attempt===1?'':' (attempt '+attempt+')');
}

/** Show the delivery once in the ordinary intake stream; full keeps its detail. */
export function deliveryIntakeLine(verb:string,result:DeliveryResult,full=false):string{
    const label=deliveryProgressLabel(result);
    return full?verb+' '+label+'\n  Patch: '+result.filename+'\n  Commit: '+result.subject+'\n':
        verb+' '+label+' — '+result.filename+'\n';
}

export function verificationStart(result:DeliveryResult,label:string,verification:string,revision:string,filename:string,dispatch:boolean,compact:boolean):string{
    if(!compact)return (dispatch?'Queuing':'Running')+' laoban check — '+verification+'\n'+(result.batch?'':'  Patch: '+filename+'\n')+'  Revision: '+revision+'\n';
    const short=revision.slice(0,12);
    if(dispatch)return label+' — verification queued at '+short+'\n';
    return result.batch?result.batch.members.length+' deliveries committed. Checking together at '+short+'.\n':
        'Delivery committed. Checking at '+short+'.\n';
}

/** The batch summary already reports a successful shared local check. */
export function verificationSuccess(result:DeliveryResult,verification:string,moved:boolean,compact:boolean):string{
    return compact&&result.batch&&!moved?'':verification+': check '+(moved?'INCONCLUSIVE':'PASSED')+'.\n';
}

export const verificationNeedsFooter=(moved:boolean,compact:boolean)=>!compact||moved;
