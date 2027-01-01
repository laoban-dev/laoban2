import {useState} from 'react';
import type {ReactNode} from 'react';
import type {TaskActivityInspection,TaskActivityRow} from '../delivery-inspection';
import {detailHref} from './navigation';
import {CommitLink,SessionLink} from './delivery-rows';
import {activityBoundary,selectedTask,visibleTasks} from './task-activity-model';

function TaskNavigator({rows,selected}:{rows:readonly TaskActivityRow[];selected:string|undefined}){
    return <aside className="task-navigator" aria-label="Task navigation">
        <div className="task-nav-heading"><span>Task ID</span><span>Patches</span></div>
        {rows.map(row=><a key={row.id} href={detailHref('tasks',row.id)} aria-current={selected===row.id?'true':undefined} title={row.title}>
            <span>{row.id}{row.closed&&<small> · closed</small>}</span><strong>{row.patchCount??'—'}</strong>
        </a>)}
        {!rows.length&&<p className="muted">No matching tasks.</p>}
    </aside>;
}
function Outstanding({row}:{row:TaskActivityRow}){
    return row.actions.length?<section><h3>Outstanding actions</h3><ul className="task-activity-list">
        {row.actions.map((action,i)=><li key={i}><strong>{action.subject||action.delivery}</strong>
            <div><span className="task-status">{action.status}</span> · {action.next}</div>
            <small>{action.subject&&<>{action.delivery} · </>}<SessionLink id={action.session}/></small></li>)}
    </ul></section>:null;
}
function Integrated({row}:{row:TaskActivityRow}){
    return <section><h3>Integrated patches</h3>{row.commits.length?<ul className="task-activity-list">
        {row.commits.map(commit=><li key={commit.revision}><strong>{commit.subject}</strong><small>
            {commit.number!==undefined?<a href={detailHref('releases','patch:'+commit.number)}>#{commit.number}</a>:'Patch number unrecorded'}
            {commit.attempt>1&&' · attempt '+commit.attempt} · <CommitLink sha={commit.revision}/></small></li>)}
    </ul>:<p className="muted">{row.patchCount===null?'Release evidence unavailable.':'No integrated patches in the observed range.'}</p>}</section>;
}
function TaskSummary({row,details}:{row:TaskActivityRow;details:ReactNode}){
    return <section className="task-summary"><h2>{row.id}</h2>
        {row.title!==row.id&&<p className="muted">{row.title}</p>}
        <Outstanding row={row}/><Integrated row={row}/>
        {details&&<details><summary>All recorded task evidence</summary>{details}</details>}
    </section>;
}
export function TaskActivity({activity,selected,details}:{activity:TaskActivityInspection;selected:string|undefined;details:(id:string)=>ReactNode}){
    const [all,setAll]=useState(false),[find,setFind]=useState('');
    const rows=visibleTasks(activity,find,all,selected);
    const task=selectedTask(activity,rows,selected);
    return <><p className="muted">{activityBoundary(activity)}</p>
        <div className="session-controls"><label>Find task <input value={find} onChange={e=>setFind(e.target.value)}/></label>
            <label><input type="checkbox" checked={all} onChange={e=>setAll(e.target.checked)}/> Show inactive tasks</label></div>
        <div className="task-workbench"><TaskNavigator rows={rows} selected={task?.id}/>
            {task?<TaskSummary row={task} details={details(task.id)}/>:<p>{selected?'Task not found.':'Select a task or show inactive tasks.'}</p>}
        </div></>;
}
