import type {DeliveryRow,InspectionHead,TaskRow,DeliveryInspection} from '../delivery-inspection';
import {detailHref} from './navigation';

export function SessionLink({id}:{id:string|undefined}){
    return id?<a href={detailHref('sessions',id)}>{id}</a>:<>—</>;
}
export function CommitLink({sha}:{sha:string|undefined}){
    return sha?<a href={detailHref('git',sha)} title={sha}><code>{sha.slice(0,12)}</code></a>:<>—</>;
}
export function Head({head,next}:{head:InspectionHead;next:string}){
    return <section><dl className="facts"><dt>Inspected HEAD</dt><dd><CommitLink sha={head.revision}/></dd>
        <dt>Verification</dt><dd>{head.check}{head.dirty?' · Working tree dirty':''}{head.headMoved?' · HEAD moved during inspection':''}</dd>
        <dt>Check session</dt><dd><SessionLink id={head.session}/></dd>
        <dt>Next action</dt><dd>{next||'—'}</dd></dl></section>;
}
function Manifest({row}:{row:DeliveryRow}){
    const m=row.manifest;
    return m?<><div><a href={detailHref('tasks',m.thread.id)}>{m.thread.title}</a> · {m.change.id} · attempt {m.change.attempt}</div>
        {!!m.supersedes?.length&&<div>Supersedes: {m.supersedes.join(', ')}</div>}
        {m.resolves?.map(r=><div key={r.session+r.key}>Resolves #{r.number} {r.key} · <SessionLink id={r.session}/></div>)}</>:null;
}
function Evidence({row}:{row:DeliveryRow}){
    return <><div>Recorded: <SessionLink id={row.session}/></div>
        {row.deliverySession&&row.deliverySession!==row.session&&<div>Receipt: <SessionLink id={row.deliverySession}/></div>}
        {row.inspectSession&&<div>Inspect: <SessionLink id={row.inspectSession}/></div>}
        {row.batch&&<details><summary>Shared check at <CommitLink sha={row.batch.revision}/></summary>
            {row.batch.members.map(m=><div key={m.session}>{m.filename} · <SessionLink id={m.session}/></div>)}</details>}</>;
}
export function DeliveryTable({rows}:{rows:readonly DeliveryRow[]}){
    return rows.length?<div className="table-scroll"><table><thead><tr><th>Delivery</th><th>Result</th><th>Git</th><th>Session evidence</th></tr></thead>
        <tbody>{rows.map((r,i)=><tr key={i}><td>{r.number!==undefined&&<><a href={detailHref('releases','patch:'+r.number)}>#{r.number}</a>{' '}</>}{r.filename}<Manifest row={r}/>
            {(r.message||r.subject)&&<details><summary>{(r.message??r.subject)?.split(/\r?\n/,1)[0]}</summary><pre>{r.message??r.subject}</pre></details>}</td>
            <td>{r.state}{r.reason&&<div>{r.reason}</div>}</td><td><CommitLink sha={r.revision}/>
                {r.checkedRevision&&<div>Checked: <CommitLink sha={r.checkedRevision}/></div>}
                {r.matchedRevision&&<div>Matched: <CommitLink sha={r.matchedRevision}/></div>}</td><td><Evidence row={r}/></td></tr>)}</tbody></table></div>:<p className="muted">No recorded rows.</p>;
}
export function ResolutionLinks({links}:{links:TaskRow['links']}){
    return links.length?<section><h3>Resolution deliveries</h3><div className="table-scroll"><table><thead><tr><th>Target</th><th>Response</th><th>Result</th><th>Proof</th></tr></thead>
        <tbody>{links.map((l,i)=><tr key={i}><td>#{l.target.number} {l.target.key}<div><SessionLink id={l.target.session}/></div></td>
            <td>{l.response.filename}<div><SessionLink id={l.response.session}/></div></td><td>{l.state}</td>
            <td><SessionLink id={l.proof?.session}/> · <CommitLink sha={l.proof?.revision}/></td></tr>)}</tbody></table></div></section>:null;
}
export function Recoveries({rows}:{rows:DeliveryInspection['patches']['recovered']}){
    return rows.length?<section><h3>Recently recovered</h3><ul>{rows.map((r,i)=><li key={i}>{r.patch.filename} · Failed: <SessionLink id={r.failureSession}/> · Proof: <SessionLink id={r.proof.session}/> at <CommitLink sha={r.proof.revision}/></li>)}</ul></section>:null;
}
