import {useEffect,useState} from 'react';
import {formatWorkerDuration} from '@laoban/worker';
import type {WorkerPoolDiagnostics,WorkerConsoleObservation} from '@laoban/worker';
import {useQuery} from './query';

type Row=WorkerPoolDiagnostics['live'][number];
type Expired=WorkerPoolDiagnostics['expired'][number];
type LogSelection={name:string;id:string;jcl?:string|undefined};
const refreshMs=5000;
const duration=(ms:number|undefined)=>ms===undefined?'Unknown':formatWorkerDuration(ms);
const concurrency=(row:Row)=>{
    const limits=row.heartbeat.concurrency,override=row.diagnostics.job?.workerOverride;
    if(!limits)return override===undefined?'Unknown':override+' local (other limits unknown)';
    return (override??limits.localWorkers)+' local / '+(limits.pnpmWorkspaceConcurrency??'default')+' pnpm / '+(limits.nodeTestConcurrency??'default')+' node / '+(limits.isolatedNodeTestConcurrency??limits.nodeTestConcurrency??'default')+' isolated node';
};
function Job({row}:{row:Row}){
    const job=row.diagnostics.job;
    if(!job)return <span className="muted">{row.heartbeat.sessionId?'Job details unavailable':'No current job'}</span>;
    return <><strong>{job.script}</strong> {job.project} <code title={job.revision}>{job.revision.slice(0,12)}</code>
        {job.deliveryLabel&&<div>{job.deliveryLabel}</div>}
        <div>Session: {job.session??'None'} · {job.result??job.admission??'Admission unknown'} · {duration(job.elapsedMs)} elapsed</div>
        <div>Last observed stage: {job.lastStage??'Unavailable'}</div>
        <div>Last console output: {duration(job.lastOutputAgeMs)}{job.lastOutputAgeMs!==undefined?' ago':''}</div></>;
}
function Repositories({row}:{row:Row}){
    const repositories=Object.entries(row.heartbeat.repositories??{});
    if(!repositories.length)return null;
    return <details><summary>{repositories.length} cached {repositories.length===1?'project':'projects'}</summary>
        {repositories.map(([project,sha])=><div key={project}>{project} <code title={sha}>{sha.slice(0,12)}</code></div>)}</details>;
}
function WorkerRow({row,select}:{row:Row;select:(log:LogSelection)=>void}){
    const {registration,heartbeat,diagnostics}=row;
    return <tr><td><strong>{registration.name}</strong><div className="muted worker-id">{registration.id}</div></td>
        <td><strong>{heartbeat.status}</strong>{!heartbeat.execution&&<div>No execution capability</div>}
            <div>{duration(diagnostics.heartbeatAgeMs)} ago</div><div>Uptime: {duration(diagnostics.uptimeMs)}</div></td>
        <td>{concurrency(row)}<Repositories row={row}/></td><td><Job row={row}/>{heartbeat.sessionId&&<div>JCL: {heartbeat.sessionId}</div>}</td>
        <td><button onClick={()=>select({name:registration.name,id:registration.id,jcl:heartbeat.sessionId})}>{heartbeat.sessionId?'View log':'Latest log'}</button></td></tr>;
}
function ExpiredRow({row,select}:{row:Expired;select:(log:LogSelection)=>void}){
    return <tr><td><strong>{row.registration.name}</strong><div className="muted worker-id">{row.registration.id}</div></td>
        <td><strong className="warning">Expired</strong><div>{duration(row.heartbeatAgeMs)} ago</div></td><td>—</td>
        <td>{row.heartbeat.sessionId?'Last JCL: '+row.heartbeat.sessionId:'—'}</td><td><button onClick={()=>select({name:row.registration.name,id:row.registration.id,jcl:row.heartbeat.sessionId})}>View log</button></td></tr>;
}
function PoolTable({data,select}:{data:WorkerPoolDiagnostics;select:(log:LogSelection)=>void}){
    const sorted=<T extends Row|Expired>(rows:readonly T[])=>[...rows].sort((a,b)=>a.registration.name.localeCompare(b.registration.name,undefined,{numeric:true}));
    return <><p>{data.summary}</p><p className="muted">Observed {new Date(data.observedAt).toLocaleTimeString()} · refreshes every 5 seconds</p>
        {!data.live.length&&!data.expired.length?<p>No workers registered.</p>:<div className="table-scroll"><table>
            <thead><tr><th>Worker</th><th>Status / heartbeat</th><th>Parallelism</th><th>Current work</th><th>Console</th></tr></thead>
            <tbody>{sorted(data.live).map(row=><WorkerRow key={row.registration.id} row={row} select={select}/>)}
                {sorted(data.expired).map(row=><ExpiredRow key={row.registration.id} row={row} select={select}/>)}</tbody>
        </table></div>}</>;
}
function Console({selection,revision,close}:{selection:LogSelection;revision:number;close:()=>void}){
    const [pinned,pin]=useState(selection.jcl);
    const url='/api/workers/'+encodeURIComponent(selection.id)+'/log'+(pinned?'?jcl='+encodeURIComponent(pinned):'');
    const state=useQuery<WorkerConsoleObservation>(url,revision,refreshMs);
    // Once a historical console has been selected, keep its JCL even if the worker starts another job.
    useEffect(()=>{if(state.kind==='ready'&&state.data.kind==='console'&&!pinned)pin(state.data.sessionId);},[state,pinned]);
    return <section className="worker-console"><div className="console-heading"><h2>Console — {selection.name}</h2><button onClick={close}>Close</button></div>
        {state.kind==='loading'?<p role="status">Loading console…</p>:state.kind==='error'?<p role="alert">{state.message}</p>:
            state.data.kind==='unavailable'?<p>{state.data.reason}</p>:<>
                <p>JCL: {state.data.sessionId}{state.data.truncated?' · Showing latest 64 KiB':''}</p>
                <pre>{state.data.text||'No console output yet.'}</pre></>}</section>;
}
export function Workers({revision}:{revision:number}){
    const state=useQuery<WorkerPoolDiagnostics>('/api/workers',revision,refreshMs);
    const [selection,select]=useState<LogSelection>();
    return <>{state.kind==='loading'?<p role="status">Loading workers…</p>:state.kind==='error'?<p role="alert">{state.message}. Check worker configuration and communication directory.</p>:
        <PoolTable data={state.data} select={select}/>}
        {selection&&<Console key={selection.id+':'+(selection.jcl??'latest')} selection={selection} revision={revision} close={()=>select(undefined)}/>}</>;
}
