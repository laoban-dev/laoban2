import {useState} from 'react';
import type {ReleaseCommit,ReleaseDetail,ReleaseEvidence,ReleaseHistory,ReleasePatch,ReleaseTag,ReleaseNotes} from '../release-inspection';
import {CommitLink,SessionLink} from './delivery-rows';
import {detailHref} from './navigation';
import {useQuery} from './query';

export const releaseHref=(version:string)=>detailHref('releases',version);
export const releasePatchHref=(number:number)=>releaseHref('patch:'+number);
const patchId=(selected:string|undefined)=>selected?.startsWith('patch:')?selected.slice(6):undefined;

function Warnings({data}:{data:ReleaseEvidence}){
    return <section><p>Local Git tags only. Publication and verification are not established.</p>
        {!data.complete&&<p className="warning">Incomplete Git history; release membership and change ranges may be incomplete.</p>}
        {data.dirty&&<p className="warning">Working tree modified; uncommitted changes are excluded from comparisons.</p>}
        {data.sessionEvidence==='unavailable'&&<p className="warning">Retained session evidence unavailable; missing provenance remains unknown.</p>}
        <p>Observed HEAD: <CommitLink sha={data.head}/></p></section>;
}
function Tags({tags}:{tags:readonly ReleaseTag[]}){
    return tags.length?<>{tags.map(t=><span key={t.tag}><a href={releaseHref(t.version)}>{t.tag}</a>{' '}</span>)}</>:<>None known</>;
}
function TagTable({data}:{data:ReleaseHistory}){
    return <section><h2>Local releases</h2>{data.releases.length?<div className="table-scroll"><table><thead><tr><th>Tag</th><th>Revision</th><th>Date</th><th>Reachability</th></tr></thead>
        <tbody>{data.releases.map(t=><tr key={t.tag}><td><a href={releaseHref(t.version)}>{t.tag}</a></td><td><CommitLink sha={t.revision}/></td>
            <td>{t.date}</td><td>{t.reachableFromHead?'Reachable from HEAD':'Off HEAD ancestry'}</td></tr>)}</tbody></table></div>:<p>No local version tags found.</p>}</section>;
}
function Provenance({commit}:{commit:ReleaseCommit}){
    const {delivery,sessionProvenance:session}=commit;
    return <>{delivery&&<div>Git trailers: <a href={detailHref('tasks',delivery.thread)}>{delivery.thread}</a> · {delivery.change} · attempt {delivery.attempt}
        {delivery.patchNumber!==undefined&&<div><a href={releasePatchHref(delivery.patchNumber)}>#{delivery.patchNumber}</a> {delivery.filename}</div>}
        {delivery.patchNumber===undefined&&delivery.filename&&<div>{delivery.filename}</div>}</div>}
        {session&&<div>Recovered from session: {session.patchNumber!==undefined&&<a href={releasePatchHref(session.patchNumber)}>#{session.patchNumber}</a>} {session.filename}
            {session.sessions.map(id=><div key={id}><SessionLink id={id}/></div>)}</div>}
        {!delivery&&!session&&<span className="muted">No recorded delivery identity</span>}</>;
}
function CommitTable({commits}:{commits:readonly ReleaseCommit[]}){
    const [find,setFind]=useState(''),[limit,setLimit]=useState(50);
    const rows=commits.filter(c=>JSON.stringify(c).toLowerCase().includes(find.toLowerCase()));
    return <section><h3>Commits ({commits.length})</h3><label>Find commit <input value={find} onChange={e=>{setFind(e.target.value);setLimit(50);}}/></label>
        {!rows.length?<p>No matching commits.</p>:<div className="table-scroll"><table><thead><tr><th>Revision</th><th>Commit message</th><th>Delivery provenance</th></tr></thead>
            <tbody>{rows.slice(0,limit).map(c=><tr key={c.revision}><td><CommitLink sha={c.revision}/></td>
                <td><details><summary>{c.subject||'(empty message)'}</summary><pre>{c.message}</pre></details></td><td><Provenance commit={c}/></td></tr>)}</tbody></table></div>}
        {limit<rows.length&&<button onClick={()=>setLimit(n=>n+50)}>Show 50 more</button>}</section>;
}
function Notes({notes}:{notes:ReleaseNotes}){
    return <section><h3>Working-tree release notes {notes.version}</h3>
        <p className="muted">Local Markdown, not proof of published notes.</p>
        {notes.kind==='recorded'?<><p><code>{notes.path}</code></p><pre>{notes.text}</pre></>:<p>{notes.kind==='missing'?'No recorded notes file.':'Notes unavailable.'}</p>}</section>;
}
function Comparison({data}:{data:ReleaseDetail}){
    const c=data.comparison;
    return <section><h2>{c.target?'Release '+c.target.version:'Changes at HEAD'}</h2><Warnings data={c}/>
        <dl className="facts"><dt>Target revision</dt><dd><CommitLink sha={c.revision}/></dd>
            <dt>Since</dt><dd>{c.baseline?<Tags tags={[c.baseline]}/>: 'Beginning of available history (no previous reachable release)'}</dd>
            <dt>Other ancestral baselines</dt><dd><Tags tags={c.baselineAlternatives}/></dd></dl>
        {!!c.baselineAlternatives.length&&<p className="warning">Ambiguous baseline; select an explicit ancestral release for HEAD comparisons.</p>}
        <CommitTable commits={c.commits}/><Notes notes={data.notes}/></section>;
}
function ComparisonQuery({url,revision}:{url:string;revision:number}){
    const state=useQuery<ReleaseDetail>(url,revision);
    if(state.kind==='loading')return <p role="status">Inspecting change range…</p>;
    if(state.kind==='error')return <p role="alert">{state.message}</p>;
    return <Comparison data={state.data}/>;
}
function PatchQuery({number,revision}:{number:string;revision:number}){
    const state=useQuery<ReleasePatch>('/api/releases/patch/'+encodeURIComponent(number),revision);
    if(state.kind==='loading')return <p role="status">Inspecting patch membership…</p>;
    if(state.kind==='error')return <p role="alert">{state.message}</p>;
    const data=state.data;
    return <section><h2>Patch #{data.number}</h2><Warnings data={data}/>
        <p>{data.commitsWithoutPatchNumber} observed commits without a recorded patch number.</p>
        {!data.matches.length&&<p>No matching recorded patch number in available history or session evidence.</p>}
        {data.matches.map(m=><section key={m.commit.revision}><h3><CommitLink sha={m.commit.revision}/> · {m.commit.subject}</h3><Provenance commit={m.commit}/>
            <p>{m.reachableFromHead?'Reachable from HEAD':'Off HEAD ancestry'}</p><p>First ancestral release(s): <Tags tags={m.firstReleases}/></p>
            <p>Containing releases: <Tags tags={m.releases}/></p><details><summary>Full commit message</summary><pre>{m.commit.message}</pre></details></section>)}</section>;
}
function PatchSearch(){
    const [number,setNumber]=useState('');
    return <form className="session-controls" onSubmit={e=>{e.preventDefault();location.hash=releaseHref('patch:'+number);}}>
        <label>Find patch <input value={number} inputMode="numeric" pattern="[1-9][0-9]*" required onChange={e=>setNumber(e.target.value)}/></label><button>Find releases</button></form>;
}
function HeadChanges({history,revision}:{history:ReleaseHistory;revision:number}){
    const [since,setSince]=useState('');
    const url='/api/releases/changes'+(since?'?since='+encodeURIComponent(since):'');
    return <><label>Compare HEAD since <select value={since} onChange={e=>setSince(e.target.value)}><option value="">Latest ancestral release (automatic)</option>
        {history.releases.filter(t=>t.reachableFromHead).map(t=><option key={t.tag} value={t.version}>{t.tag}</option>)}</select></label>
        <ComparisonQuery key={url} url={url} revision={revision}/></>;
}
export function Releases({revision,selected}:{revision:number;selected:string|undefined}){
    const state=useQuery<ReleaseHistory>('/api/releases',revision);
    const patch=patchId(selected);
    if(state.kind==='loading')return <p role="status">Inspecting local release tags…</p>;
    if(state.kind==='error')return <p role="alert">{state.message}</p>;
    return <><PatchSearch/><p><a href="#releases">Changes at HEAD</a></p><TagTable data={state.data}/>
        {patch!==undefined?<PatchQuery key={patch} number={patch} revision={revision}/>:selected?
            <ComparisonQuery key={selected} url={'/api/releases/show/'+encodeURIComponent(selected)} revision={revision}/>:
            <HeadChanges history={state.data} revision={revision}/>}</>;
}
