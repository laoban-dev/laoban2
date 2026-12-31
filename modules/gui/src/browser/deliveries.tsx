import {useState} from 'react';
import type {ProjectOverview} from '@laoban/module-discovery';
import type {DeliveryInspection,TaskRow,ActionRow} from '../delivery-inspection';
import {detailHref} from './navigation';
import {useQuery} from './query';
import type {Loading} from './query';
import {CommitLink,DeliveryTable,Head,Recoveries,ResolutionLinks,SessionLink} from './delivery-rows';

function TaskDetail({task}:{task:TaskRow}){
    return <section><h2>{task.title}</h2><p><a href="#tasks">All tasks</a> · {task.id}</p>
        <h3>Outstanding and retained attention</h3><DeliveryTable rows={task.attention}/>
        <h3>Delivery history</h3><DeliveryTable rows={task.history}/>
        <ResolutionLinks links={task.links}/>
        {!!task.resolutions.length&&<><h3>Resolution history</h3><ul>{task.resolutions.map((r,i)=><li key={i}>#{r.number} {r.filename} · {r.noChange?'No change — '+r.noChange.reason:r.ignored?'Ignored':r.copied?'Clipboard prepared':'Requested — clipboard not confirmed'} · <SessionLink id={r.session}/> (target <SessionLink id={r.targetSession}/>)</li>)}</ul></>}
    </section>;
}
function Tasks({data,selected}:{data:DeliveryInspection;selected:string|undefined}){
    const [all,setAll]=useState(false),[find,setFind]=useState('');
    const rows=data.tasks.overview.rows.filter(r=>(all||!r.closed||r.actions.length>0)&&[r.id,r.title].some(v=>v.toLowerCase().includes(find.toLowerCase())));
    const task=data.tasks.tasks.find(r=>r.id===selected);
    if(selected)return task?<TaskDetail task={task}/>:<p>Task not found. <a href="#tasks">All tasks</a></p>;
    return <><Head head={data.tasks.head} next={data.next}/>
        <div className="session-controls"><label>Find task <input value={find} onChange={e=>setFind(e.target.value)}/></label>
            <label><input type="checkbox" checked={all} onChange={e=>setAll(e.target.checked)}/> Include closed tasks</label></div>
        {!rows.length?<p>No matching tasks.</p>:<div className="table-scroll"><table><thead><tr><th>Task</th><th>Delivery / result</th><th>Next action</th></tr></thead>
            <tbody>{rows.map(r=><tr key={r.id}><td><a href={detailHref('tasks',r.id)}>{r.title}</a><div className="muted">{r.id} · {data.threads.find(t=>t.id===r.id)?.state??'Recorded history'}</div></td>
                {r.actions.length?<><td colSpan={2}>{r.actions.map((a,i)=><div className="task-action" key={i}><strong>{a.delivery}</strong> · {a.status}<div>{a.next} · <SessionLink id={a.session}/></div></div>)}</td></>:<><td>{r.latest} · {r.result}</td><td>No outstanding action</td></>}</tr>)}</tbody></table></div>}
        {!!data.tasks.overview.failedScopes.length&&<p className="warning">{data.tasks.overview.failedScopes.join('; ')}</p>}
        {!!data.tasks.overview.otherActions.length&&<section><h3>Other project actions</h3><ul>{data.tasks.overview.otherActions.map((a,i)=><li key={i}>{a.delivery} · {a.status} · {a.next} · <SessionLink id={a.session}/></li>)}</ul></section>}
        <p className="muted">{data.tasks.overview.ignored} ignored (evidence retained in Patches)</p></>;
}
const headings:Record<string,string>={incoming:'Incoming',needsResolution:'Needs resolution',resolutionRequested:'Resolution requested',resolutionReceived:'Resolution received',inProgress:'In progress',needsAttention:'Needs attention',ignored:'Ignored'};
function Actions({stage,rows}:{stage:string;rows:readonly ActionRow[]}){
    return rows.length?<section><h3>{headings[stage]??stage}</h3><div className="table-scroll"><table><thead><tr><th>Delivery</th><th>Task</th><th>Status</th><th>Next action</th><th>Session</th></tr></thead>
        <tbody>{rows.map((r,i)=><tr key={i}><td>{r.number===undefined?'':'#'+r.number+' '}{r.filename}</td><td>{r.taskId?<a href={detailHref('tasks',r.taskId)}>{r.task}</a>:r.task}</td>
            <td>{r.status}</td><td>{r.nextAction}</td><td><SessionLink id={r.session}/>{r.deliverySession&&r.deliverySession!==r.session&&<div>Receipt: <SessionLink id={r.deliverySession}/></div>}</td></tr>)}</tbody></table></div></section>:null;
}
function Patches({data}:{data:DeliveryInspection}){
    const {patches}=data;
    const [find,setFind]=useState('');
    const rows=data.history.filter(r=>[r.filename,r.manifest?.thread.id,r.revision,String(r.number)].some(v=>v?.toLowerCase().includes(find.toLowerCase())));
    return <><Head head={patches} next={data.next}/>
        {!patches.items.length&&<p>No outstanding deliveries.</p>}
        {Object.entries(patches.actions).map(([stage,rows])=><Actions key={stage} stage={stage} rows={rows}/>)}
        <details><summary>Attention evidence ({patches.items.length})</summary><DeliveryTable rows={patches.items}/></details>
        <ResolutionLinks links={patches.links}/><Recoveries rows={patches.recovered}/>
        {!!patches.recent.length&&<section><h3>Recently verified</h3><ul>{patches.recent.map((r,i)=><li key={i}>#{r.number} {r.filename} · <CommitLink sha={r.revision}/> · <SessionLink id={r.session}/></li>)}</ul></section>}
        <h2>Recorded deliveries</h2><label>Find delivery <input value={find} onChange={e=>setFind(e.target.value)} placeholder="Filename, task, number or commit"/></label>
        <DeliveryTable rows={rows}/></>;
}
function Verification({data,revision}:{data:DeliveryInspection;revision:string}){
    const rows=data.verification.filter(v=>v.revision===revision);
    return <section><h3>Recorded verification observations</h3>{rows.length?<ul>{rows.map((v,i)=><li key={i}>{v.state} · {v.wholeProject===undefined?'Scope unknown':v.wholeProject?'Whole project':'Not whole project'} · <SessionLink id={v.session}/></li>)}</ul>:<p>No matching verification observations.</p>}</section>;
}
function GitHistory({data,selected}:{data:DeliveryInspection;selected:string|undefined}){
    const [find,setFind]=useState(''),[limit,setLimit]=useState(50);
    const rows=data.commits.filter(r=>[r.revision,r.message].some(v=>v.toLowerCase().includes(find.toLowerCase())));
    const commit=data.commits.find(r=>r.revision===selected);
    return <><Head head={data.tasks.head} next={data.next}/>
        {selected&&<section><h2>Commit {selected}</h2><a href="#git">All commits</a>
            {commit?<><pre>{commit.message}</pre><Verification data={data} revision={selected}/><h3>Related delivery sessions</h3><DeliveryTable rows={data.history.filter(r=>r.revision===selected||r.checkedRevision===selected||r.batch?.revision===selected)}/></>:<p>Commit not in the inspected HEAD history.</p>}</section>}
        <h2>Reachable Git history</h2><label>Find commit <input value={find} onChange={e=>{setFind(e.target.value);setLimit(50);}}/></label>
        <p className="muted">{rows.length} matching observed commits. A commit without delivery trailers has no recorded delivery identity.</p>
        {!rows.length?<p>No matching commit evidence.</p>:<div className="table-scroll"><table><thead><tr><th>Revision</th><th>Commit message</th><th>Delivery</th></tr></thead>
            <tbody>{rows.slice(0,limit).map(r=><tr key={r.revision}><td><CommitLink sha={r.revision}/></td><td>{r.message.split(/\r?\n/,1)[0]}</td>
                <td>{r.delivery?<><a href={detailHref('tasks',r.delivery.thread)}>{r.delivery.thread}</a> · {r.delivery.change} · attempt {r.delivery.attempt}{r.delivery.patchNumber&&<div>#{r.delivery.patchNumber} {r.delivery.filename}</div>}</>:'—'}</td></tr>)}</tbody></table></div>}
        {limit<rows.length&&<button onClick={()=>setLimit(n=>n+50)}>Show 50 more</button>}</>;
}
export function Deliveries({page,revision,selected}:{page:'tasks'|'patches'|'git';revision:number;selected:string|undefined}){
    const state=useQuery<DeliveryInspection>('/api/deliveries',revision);
    if(state.kind==='loading')return <p role="status">Inspecting delivery and Git evidence…</p>;
    if(state.kind==='error')return <p role="alert">{state.message}</p>;
    if(page==='git')return <GitHistory data={state.data} selected={selected}/>;
    return page==='tasks'?<Tasks data={state.data} selected={selected}/>:<Patches data={state.data}/>;
}
export function GitView({state,revision,selected}:{state:Loading<ProjectOverview>;revision:number;selected:string|undefined}){
    const git=state.kind==='ready'?state.data.git:undefined;
    return <>{git?.kind==='repository'?<><dl className="facts"><dt>Working tree</dt><dd>{git.dirty?'Modified':'Clean'}</dd><dt>Current revision</dt><dd><CommitLink sha={git.commitSha??undefined}/></dd></dl>
        {!!git.changedFiles.length&&<details open><summary>Changed files ({git.changedFiles.length})</summary><ul>{git.changedFiles.map(f=><li key={f}>{f}</li>)}</ul></details>}</>:
        <p className="muted">{git?.kind==='unavailable'?git.reason:'Current Git observation unavailable'}</p>}
        <Deliveries page="git" revision={revision} selected={selected}/></>;
}
