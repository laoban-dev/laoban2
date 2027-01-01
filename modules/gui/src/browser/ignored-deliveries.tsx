import type {IgnoredDelivery} from '../delivery-inspection';
import {detailHref} from './navigation';
import {CommitLink,ResolutionLinks,SessionLink} from './delivery-rows';

import {ignoredHref,ignoredRows} from './ignored-delivery-model';

export function IgnoredLink({rows,taskId}:{rows:readonly IgnoredDelivery[];taskId?:string}){
    const count=ignoredRows(rows,taskId).length;
    return count?<a href={ignoredHref(taskId)}>{count} ignored {taskId===undefined?'across the project':'for this task'} — view evidence</a>:null;
}
function IgnoredEvidence({item}:{item:IgnoredDelivery}){
    const {row,ignoreSession,responses}=item;
    return <><small>Git: <CommitLink sha={row.revision}/> · Session: <SessionLink id={row.session}/></small>
        {row.matchedRevision&&<small>Matched: <CommitLink sha={row.matchedRevision}/></small>}
        {row.checkedRevision&&<small>Checked: <CommitLink sha={row.checkedRevision}/></small>}
        {row.deliverySession&&row.deliverySession!==row.session&&<small>Delivery: <SessionLink id={row.deliverySession}/></small>}
        {row.inspectSession&&<small>Inspection: <SessionLink id={row.inspectSession}/></small>}
        {row.batch&&<small>Shared check: <CommitLink sha={row.batch.revision}/> · <SessionLink id={row.batch.session}/></small>}
        <small>Ignore record: <SessionLink id={ignoreSession}/></small><ResolutionLinks links={responses}/></>;
}
function IgnoredItem({item}:{item:IgnoredDelivery}){
    const {row,taskId,task,status}=item;
    const subject=(row.message??row.subject)?.split(/\r?\n/,1)[0];
    return <li><strong>{subject||row.filename}</strong>
        <small>{row.number!==undefined&&<><a href={detailHref('releases','patch:'+row.number)}>#{row.number}</a>{' · '}</>}
            {subject&&row.filename+' · '}{taskId?<a href={detailHref('tasks',taskId)}>{task}</a>:task}</small>
        <div>{status} · {item.kind==='already-present'?'Recorded as already present':'Investigation ignored'}</div>
        {row.reason&&<div>Recorded reason: {row.reason}</div>}
        <IgnoredEvidence item={item}/></li>;
}
export function IgnoredDeliveries({rows,taskId}:{rows:readonly IgnoredDelivery[];taskId?:string}){
    const evidence=ignoredRows(rows,taskId);
    return <section><h2>Ignored deliveries ({evidence.length}){taskId!==undefined?' — '+taskId:''}</h2>
        <p className="muted">Retained planner evidence, not outstanding actions. An ignore decision is not verification.</p>
        {taskId!==undefined&&<p><a href={ignoredHref()}>All project ignored deliveries</a> · <a href={detailHref('tasks',taskId)}>Back to task</a></p>}
        <p><a href="#patches">All patches</a></p>
        {evidence.length?<ul className="task-activity-list">{evidence.map((item,i)=><IgnoredItem key={i} item={item}/>)}</ul>:<p>No ignored deliveries in this scope.</p>}
    </section>;
}
