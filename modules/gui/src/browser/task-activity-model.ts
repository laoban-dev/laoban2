import type {TaskActivityInspection,TaskActivityRow} from '../delivery-inspection';

export const visibleTasks=(activity:TaskActivityInspection,find:string,all:boolean,selected:string|undefined)=>
    activity.rows.filter(row=>(all||row.id===selected||row.patchCount===null||row.patchCount>0||row.actions.length>0)&&
        [row.id,row.title].some(value=>value.toLowerCase().includes(find.toLowerCase())));

export const selectedTask=(activity:TaskActivityInspection,visible:readonly TaskActivityRow[],selected:string|undefined)=>
    selected===undefined?visible[0]:activity.rows.find(row=>row.id===selected);

export function activityBoundary(activity:TaskActivityInspection):string{
    const b=activity.boundary;
    if(b.kind==='unavailable')return 'Release comparison unavailable — patch counts unknown.';
    const scope=b.tag?'Since '+b.tag:'All reachable history (no local release tag)';
    return [scope,'Local tags, not confirmed publication',b.complete?'':'Incomplete Git history; observed commits only',
        b.alternatives.length?'Other ancestral baselines: '+b.alternatives.join(', '):''].filter(Boolean).join(' · ');
}
