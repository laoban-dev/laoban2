import type {IgnoredDelivery} from '../delivery-inspection';
import {detailHref} from './navigation';

export const ignoredHref=(taskId?:string)=>detailHref('patches',taskId===undefined?'ignored':'ignored:'+taskId);
export const ignoredScope=(selected:string|undefined)=>selected==='ignored'?{taskId:undefined}:
    selected?.startsWith('ignored:')?{taskId:selected.slice('ignored:'.length)}:undefined;
export const ignoredRows=(rows:readonly IgnoredDelivery[],taskId?:string)=>taskId===undefined?rows:rows.filter(row=>row.taskId===taskId);
