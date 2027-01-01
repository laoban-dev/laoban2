import {useEffect,useRef,useState} from 'react';
import type {ReactNode} from 'react';
import type {TaskActivityInspection,TaskActivityRow,TaskActivityCommit,ActivityHistoryCommit,IgnoredDelivery} from '../delivery-inspection';
import {detailHref} from './navigation';
import {CommitLink,SessionLink} from './delivery-rows';
import {activityBoundary,activitySelection,taskCommitId} from './task-activity-model';
import {TaskGitHistory} from './task-git-history';
import {IgnoredLink} from './ignored-deliveries';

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
function IntegratedEntry({commit,selected}:{commit:TaskActivityCommit;selected:boolean}){
    const ref=useRef<HTMLAnchorElement>(null);
    useEffect(()=>{if(selected)ref.current?.scrollIntoView({block:'nearest'});},[selected]);
    return <li><a ref={ref} className="task-commit-select" aria-current={selected?'true':undefined} href={detailHref('tasks',taskCommitId(commit.revision))}><strong>{commit.subject}</strong></a><small>
        {commit.number!==undefined?<a href={detailHref('releases','patch:'+commit.number)}>#{commit.number}</a>:'Patch number unrecorded'}
        {commit.attempt>1&&' · attempt '+commit.attempt} · <CommitLink sha={commit.revision}/></small></li>;
}
function Integrated({row,revision}:{row:TaskActivityRow;revision:string|undefined}){
    return <section><h3>Integrated patches</h3>{row.commits.length?<ul className="task-activity-list">
        {row.commits.map(commit=><IntegratedEntry key={commit.revision} commit={commit} selected={commit.revision===revision}/>)}
    </ul>:<p className="muted">{row.patchCount===null?'Release evidence unavailable.':'No integrated patches in the observed range.'}</p>}</section>;
}
function TaskSummary({row,details,revision,ignored}:{row:TaskActivityRow;details:ReactNode;revision:string|undefined;ignored:readonly IgnoredDelivery[]}){
    return <section className="task-summary"><h2>{row.id}</h2>
        {row.title!==row.id&&<p className="muted">{row.title}</p>}
        <IgnoredLink rows={ignored} taskId={row.id}/>
        <Outstanding row={row}/><Integrated row={row} revision={revision}/>
        {details&&<details><summary>All recorded task evidence</summary>{details}</details>}
    </section>;
}
function SelectedCommit({commit}:{commit:ActivityHistoryCommit}){
    return <section className="task-summary"><h2>{commit.subject}</h2>
        <p className="muted">{commit.taskId?'Recorded task unavailable: '+commit.taskId:'No recorded delivery task for this commit.'}</p>
        <p>Git: <CommitLink sha={commit.revision}/></p></section>;
}
function MissingSelection({selected}:{selected:string|undefined}){
    return <p>{selected?.startsWith('commit:')?'Commit not in the observed release range.':selected?'Task not found.':'Select a task or show inactive tasks.'} <a href="#tasks">All tasks</a></p>;
}
export function TaskActivity({activity,selected,details,ignored}:{activity:TaskActivityInspection;selected:string|undefined;details:(id:string)=>ReactNode;ignored:readonly IgnoredDelivery[]}){
    const [all,setAll]=useState(false),[find,setFind]=useState('');
    const {rows,task,commit}=activitySelection(activity,find,all,selected);
    return <><p className="muted">{activityBoundary(activity)}</p>
        <div className="session-controls"><label>Find task <input value={find} onChange={e=>setFind(e.target.value)}/></label>
            <label><input type="checkbox" checked={all} onChange={e=>setAll(e.target.checked)}/> Show inactive tasks</label>
            <IgnoredLink rows={ignored}/></div>
        <div className="task-workbench"><TaskNavigator rows={rows} selected={task?.id}/>
            {task?<TaskSummary row={task} details={details(task.id)} revision={commit?.revision} ignored={ignored}/>:commit?<SelectedCommit commit={commit}/>:<MissingSelection selected={selected}/>}
            <TaskGitHistory activity={activity} taskId={task?.id} revision={commit?.revision}/>
        </div></>;
}
