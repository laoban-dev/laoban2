import type {DeliveryResult} from '../index';

export interface DeliveryProgressTask {readonly title:string;readonly attempt?:number}

/** Use the allocated session identity, never the session sequence or ZIP name
 * as a patch number. Legacy verification may know only the thread and file. */
export function deliveryProgressLabel(result:DeliveryResult,task?:DeliveryProgressTask):string{
    const title=result.manifest?.thread.title??task?.title??result.patchKey?.split('/')[0]??result.filename??'Delivery';
    const attempt=result.manifest?.change.attempt??task?.attempt;
    return title+(result.patchNumber===undefined?'':' — #'+result.patchNumber)+(attempt===undefined?'':' (attempt '+attempt+')');
}
