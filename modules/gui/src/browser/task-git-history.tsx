import {useEffect,useRef} from 'react';
import type {TaskActivityInspection,ActivityHistoryCommit} from '../delivery-inspection';
import {detailHref} from './navigation';
import {taskCommitId} from './task-activity-model';

function HistoryEntry({commit,taskId,selected}:{commit:ActivityHistoryCommit;taskId:string|undefined;selected:boolean}){
    const ref=useRef<HTMLAnchorElement>(null);
    useEffect(()=>{if(selected)ref.current?.scrollIntoView({block:'nearest'});},[selected]);
    return <li className={commit.taskId&&commit.taskId===taskId?'task-related':undefined}>
        <a ref={ref} href={detailHref('tasks',taskCommitId(commit.revision))} aria-current={selected?'true':undefined}>
            <strong>{commit.subject}</strong><small><code>{commit.revision.slice(0,12)}</code> · {commit.taskId??'No recorded task'}
                {commit.number!==undefined&&' · #'+commit.number}</small>
        </a></li>;
}
export function TaskGitHistory({activity,taskId,revision}:{activity:TaskActivityInspection;taskId:string|undefined;revision:string|undefined}){
    return <aside className="task-git-history" aria-label="Git history in release range"><h2>Git history</h2>
        {activity.boundary.kind==='unavailable'?<p className="muted">Release range unavailable.</p>:
            activity.history.length?<ul className="task-activity-list">{activity.history.map(commit=><HistoryEntry key={commit.revision} commit={commit} taskId={taskId} selected={revision===commit.revision}/>)}</ul>:
                <p className="muted">No commits in the observed range.</p>}
        <p><a href="#git">All reachable Git history</a></p>
    </aside>;
}
