import type {TaskActivityInspection,TaskActivityRow} from '../delivery-inspection';

export const visibleTasks=(activity:TaskActivityInspection,find:string,all:boolean,selected:string|undefined)=>
    activity.rows.filter(row=>row.id===selected||(all||row.patchCount===null||row.patchCount>0||row.actions.length>0)&&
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

export const taskCommitId=(revision:string)=>'commit:'+revision;
export const commitSelection=(activity:TaskActivityInspection,selected:string|undefined)=>
    selected?.startsWith('commit:')?activity.history.find(commit=>taskCommitId(commit.revision)===selected):undefined;

/** Exact commits and task links use the same hash navigation. An ordinary
 * commit never inherits the task that happened to be selected before it. */
export function activitySelection(activity:TaskActivityInspection,find:string,all:boolean,selected:string|undefined){
    const commit=commitSelection(activity,selected);
    const id=selected?.startsWith('commit:')?commit?.taskId:selected;
    const rows=visibleTasks(activity,find,all,id);
    const task=selected?.startsWith('commit:')?activity.rows.find(row=>row.id===id):selectedTask(activity,rows,id);
    return {rows,task,commit};
}
