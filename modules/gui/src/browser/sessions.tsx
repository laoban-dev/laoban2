import {useState} from 'react';
import type {SessionInspectionList,SessionInspectionRow,SessionInspectionDetail,SessionTextObservation,SessionCommandObservation} from '@laoban/session';
import {formatWorkerDuration} from '@laoban/worker';
import {useQuery} from './query';
import {detailHref} from './navigation';

const refreshMs=5000;
const statusText=(row:SessionInspectionRow)=>row.status==='unknown'?(row.activeMarker?'Active marker':'Incomplete'):row.status;
const outcome=(value:boolean|null)=>value===null?'Unknown':value?'Passed':'Failed';
const utc=(time:string|null)=>time??'Not recorded';
const ns=(time:number|string|null)=>time===null?'Unknown':Number(time)/1e9<60?(Number(time)/1e9).toFixed(2)+'s':formatWorkerDuration(Number(time)/1e6);
const elapsed=(row:SessionInspectionRow)=>row.started===null||row.completed===null?'—':
    formatWorkerDuration(Math.max(0,Date.parse(row.completed)-Date.parse(row.started)));
const endpoint=(id:string)=>'/api/sessions/'+encodeURIComponent(id);

function Git({git}:{git:SessionInspectionRow['git']}){
    if(git?.kind!=='repository')return <span className="muted">Git not recorded / unavailable</span>;
    return <><code>{git.commitSha?<a href={detailHref('git',git.commitSha)} title={git.commitSha}>{git.commitSha.slice(0,12)}</a>:'No commit'}</code> · {git.dirty?'Modified':'Clean'}
        {git.commitMessage&&<div title={git.commitMessage}>{git.commitMessage.split(/\r?\n/,1)[0]}</div>}</>;
}
function Warnings({warnings}:{warnings:readonly string[]}){
    return warnings.length?<details className="warning"><summary>{warnings.length} evidence warning(s)</summary><ul>
        {warnings.map((w,i)=><li key={i}>{w}</li>)}</ul></details>:null;
}
function HistoryTable({data,select,selected}:{data:SessionInspectionList;select:(row:SessionInspectionRow)=>void;selected:string|undefined}){
    const [search,setSearch]=useState('');
    const needle=search.trim().toLowerCase();
    const rows=data.rows.filter(row=>[row.session,row.commandLine,row.git?.kind==='repository'?row.git.commitSha:null,
        row.git?.kind==='repository'?row.git.commitMessage:null].some(v=>v?.toLowerCase().includes(needle)));
    return <><label>Find in displayed sessions <input value={search} onChange={e=>setSearch(e.target.value)} placeholder="Session, command or commit"/></label>
        <Warnings warnings={data.warnings}/>{rows.length===0?<p>No matching recorded sessions.</p>:<div className="table-scroll"><table>
            <thead><tr><th>Session</th><th>Command</th><th>Status</th><th>Started (UTC)</th><th>Elapsed</th><th>Git at start</th></tr></thead>
            <tbody>{rows.map(row=><tr key={row.session} className={row.session===selected?'selected-session':undefined}>
                <td><button aria-pressed={row.session===selected} onClick={()=>select(row)}>{row.session}</button></td>
                <td>{row.commandLine??'Unknown'}</td><td className={row.status==='failed'||row.status==='timed-out'?'warning':undefined}>{statusText(row)}</td>
                <td>{utc(row.started)}</td><td>{elapsed(row)}</td><td><Git git={row.git}/></td>
            </tr>)}</tbody></table></div>}</>;
}
function History({revision,status,last,selected,select}:{revision:number;status:string;last:string;selected:string|undefined;select:(row:SessionInspectionRow)=>void}){
    const state=useQuery<SessionInspectionList>('/api/sessions?last='+last+(status?'&status='+status:''),revision,refreshMs);
    if(state.kind==='loading')return <p role="status">Loading sessions…</p>;
    if(state.kind==='error')return <p role="alert">{state.message}</p>;
    return <HistoryTable data={state.data} select={select} selected={selected}/>;
}
function Summary({row}:{row:SessionInspectionRow}){
    return <dl className="facts">
        <dt>Command</dt><dd>{row.commandLine??'Unknown'}</dd><dt>Status</dt><dd>{statusText(row)}
            {row.activeMarker&&<div className="muted">Retained active marker; process liveness is not established.</div>}</dd>
        <dt>Started / completed (UTC)</dt><dd>{utc(row.started)} / {utc(row.completed)}</dd>
        <dt>Elapsed</dt><dd>{elapsed(row)}</dd><dt>Commands / evidence</dt><dd>{outcome(row.commandsSucceeded)} / {outcome(row.evidenceSucceeded)}</dd>
        <dt>Git at start</dt><dd><Git git={row.git}/></dd><dt>Git at end</dt><dd><Git git={row.gitAtEnd??null}/></dd>
    </dl>;
}
function Stages({stages}:{stages:SessionInspectionDetail['stages']}){
    return <section><h3>Workspace stages</h3>{!stages.length?<p className="muted">No recorded workspace timings.</p>:<div className="table-scroll"><table>
        <thead><tr><th>Invocation</th><th>Script / step</th><th>Elapsed</th><th>Status</th><th>Observed groups</th></tr></thead>
        <tbody>{stages.map((stage,i)=><tr key={i}><td>{stage.invocationId??stage.invocation}</td><td>{stage.script} / {stage.step}</td>
            <td>{ns(stage.durationNs)}</td><td>{outcome(stage.succeeded)}</td><td>{stage.groups}
                {stage.missingTimingInstances.length>0&&<div className="warning">{stage.missingTimingInstances.length} missing timings</div>}</td></tr>)}</tbody>
    </table></div>}</section>;
}
function Invocations({data}:{data:SessionInspectionDetail['invocations']}){
    return data.length?<section><h3>Child invocations</h3><div className="table-scroll"><table><thead><tr><th>Invocation</th><th>Command</th><th>Status</th><th>Elapsed</th><th>Git at start</th></tr></thead>
        <tbody>{data.map(({id,row})=><tr key={id}><td>{id}</td><td>{row.commandLine??'Unknown'}</td><td>{statusText(row)}</td><td>{elapsed(row)}</td><td><Git git={row.git}/></td></tr>)}</tbody>
    </table></div></section>:null;
}
function CommandRow({command,selectLog,available}:{command:SessionCommandObservation;selectLog:(path:string)=>void;available:ReadonlySet<string>}){
    const r=command.identity;
    return <tr><td>{r.attribution?.module??(r.attribution?'Workspace':'Unknown owner')}<div className="muted">{r.attribution?.project??''} {r.directory}</div></td>
        <td>{r.invocationId??r.invocation}<div>{r.script} / {r.step}</div></td><td>{outcome(command.succeeded)}</td><td>{ns(command.durationNs)}</td>
        <td>{[...command.errors,...command.warnings].map((message,i)=><div key={i}>{message}</div>)}
            {command.logPath&&available.has(command.logPath)&&<button onClick={()=>selectLog(command.logPath!)}>View log</button>}</td></tr>;
}
function Commands({data,selectLog}:{data:SessionInspectionDetail;selectLog:(path:string)=>void}){
    const [failedOnly,setFailedOnly]=useState(false);
    const [search,setSearch]=useState('');
    const rows=data.commands.filter(r=>(!failedOnly||r.succeeded===false)&&[r.identity.attribution?.module,r.identity.directory,r.identity.script].some(v=>v?.toLowerCase().includes(search.toLowerCase())));
    const available=new Set(data.logs);
    return <section><h3>Recorded command and module results</h3>
        <div className="session-controls"><label><input type="checkbox" checked={failedOnly} onChange={e=>setFailedOnly(e.target.checked)}/> Failed only</label>
            <label>Find <input value={search} onChange={e=>setSearch(e.target.value)} placeholder="Module, directory or script"/></label></div>
        {!rows.length?<p className="muted">No matching recorded results.</p>:<div className="table-scroll"><table>
            <thead><tr><th>Owner / directory</th><th>Invocation / step</th><th>Status</th><th>Time</th><th>Diagnostics / log</th></tr></thead>
            <tbody>{rows.map((command,i)=><CommandRow key={i} command={command} selectLog={selectLog} available={available}/>)}</tbody>
        </table></div>}</section>;
}
function RecordedEvents({events}:{events:SessionInspectionDetail['events']}){
    return <details><summary>Recent recorded root events ({events.length}){events.length>0?' · Last: '+events.at(-1)!.kind+' '+events.at(-1)!.instance:''}</summary>{!events.length?<p>No root events recorded; event recording is optional.</p>:
        <ul>{events.map((e,i)=><li key={i}>{e.time} · {e.kind} · {e.instance}</li>)}</ul>}</details>;
}
type LogSelection={kind:'log';path:string}|{kind:'failure'};
function TextEvidence({id,selection,revision,running,close}:{id:string;selection:LogSelection;revision:number;running:boolean;close:()=>void}){
    const path=selection.kind==='failure'?'/failure':'/log?path='+encodeURIComponent(selection.path);
    const state=useQuery<SessionTextObservation>(endpoint(id)+path,revision,running?refreshMs:undefined);
    return <section className="worker-console"><div className="console-heading"><h3>{selection.kind==='failure'?'Failure report':selection.path}</h3><button onClick={close}>Close</button></div>
        {state.kind==='loading'?<p role="status">Loading recorded text…</p>:state.kind==='error'?<p role="alert">{state.message}</p>:
            state.data.kind==='unavailable'?<p>{state.data.reason}</p>:<>{state.data.truncated&&<p className="muted">Showing bounded tail. Use the CLI for complete text.</p>}<pre>{state.data.text||'No text recorded.'}</pre></>}
    </section>;
}
function Detail({data,revision}:{data:SessionInspectionDetail;revision:number}){
    const [selection,select]=useState<LogSelection>();
    const selectLog=(path:string)=>select({kind:'log',path});
    return <><Summary row={data.row}/><Warnings warnings={data.warnings}/>
        <Invocations data={data.invocations}/><Stages stages={data.stages}/><Commands data={data} selectLog={selectLog}/><RecordedEvents events={data.events}/>
        <section><h3>Recorded logs and reports</h3>{data.failureReport&&<button onClick={()=>select({kind:'failure'})}>View failure report</button>}
            {!data.logs.length?<p className="muted">No instance logs recorded.</p>:<details><summary>{data.logs.length} instance logs</summary>
                <ul className="log-list">{data.logs.map(path=><li key={path}><button onClick={()=>selectLog(path)}>{path}</button></li>)}</ul></details>}
            {selection&&<TextEvidence key={selection.kind==='failure'?'failure':selection.path} id={data.row.session} selection={selection}
                revision={revision} running={data.row.status==='unknown'} close={()=>select(undefined)}/>}</section></>;
}
const incomplete=(data:SessionInspectionDetail)=>data.row.status==='unknown';
function SelectedSession({id,revision,close}:{id:string;revision:number;close:()=>void}){
    const state=useQuery<SessionInspectionDetail>(endpoint(id),revision,refreshMs,incomplete);
    return <section className="session-detail"><div className="console-heading"><h2>{id}</h2><button onClick={close}>Close session</button></div>
        {state.kind==='loading'?<p role="status">Loading session…</p>:state.kind==='error'?<p role="alert">{state.message}</p>:<Detail data={state.data} revision={revision}/>}
    </section>;
}
export function Sessions({revision,selected}:{revision:number;selected:string|undefined}){
    const [status,setStatus]=useState(''),[last,setLast]=useState('50');
    return <><div className="session-controls"><label>Status <select value={status} onChange={e=>setStatus(e.target.value)}>
        <option value="">All</option><option value="unknown">Incomplete / active marker</option><option value="passed">Passed</option><option value="failed">Failed</option><option value="timed-out">Timed out</option></select></label>
        <label>Latest <select value={last} onChange={e=>setLast(e.target.value)}>{['10','50','100','200'].map(n=><option key={n}>{n}</option>)}</select></label>
        <span className="muted">Refreshes every 5 seconds</span></div>
        {selected&&<SelectedSession key={selected} id={selected} revision={revision} close={()=>{location.hash='#sessions';}}/>}
        <History key={status+last} revision={revision} status={status} last={last} selected={selected} select={row=>{location.hash=detailHref('sessions',row.session);}}/></>;
}
