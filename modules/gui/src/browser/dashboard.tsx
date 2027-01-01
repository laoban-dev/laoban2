import type {ProjectOverview} from '@laoban/module-discovery';
import type {WorkerPoolDiagnostics} from '@laoban/worker';
import type {DeliveryInspection} from '../delivery-inspection';
import type {ProjectHealth} from '../health-inspection';
import {useQuery} from './query';
import {deliveryCards,placeholder,qualityCard,releaseCard,verificationCard,workerCard} from './dashboard-model';
import type {HealthCard} from './dashboard-model';
import {CommitLink} from './delivery-rows';

function Card({value}: {value:HealthCard}){
    return <a className={'health-card health-'+value.tone} href={value.href}>
        <span className="health-label">{value.label}</span><strong className="health-value">{value.value}</strong>
        <span className="health-detail">{value.detail}</span></a>;
}
function TreeState({git}:Pick<ProjectOverview,'git'>){
    if(git.kind!=='repository')return <span className="muted">Git unavailable</span>;
    return <a className={'tree-state '+(git.dirty?'warning':'muted')} href="#git">{git.dirty?'Working tree modified':'Working tree clean'}</a>;
}
function ProjectDetails({data}:{data:ProjectOverview}){
    const {project,git}=data;
    if(project.kind!=='project')return <p role="alert">{project.reason}</p>;
    const version='errors' in project.version?'Unavailable: '+project.version.errors.join('; '):project.version.value??'Unversioned';
    return <><div className="dashboard-identity"><div><strong>{project.identity.name}</strong><p className="muted">Configured version {version}</p></div>
        <TreeState git={git}/></div>
        <details className="project-details"><summary>Project details</summary><dl className="facts">
            <dt>Description</dt><dd>{project.identity.description??'—'}</dd><dt>Project directory</dt><dd>{project.identity.directory}</dd>
            <dt>Git revision</dt><dd>{git.kind==='repository'?<CommitLink sha={git.commitSha??undefined}/>:git.reason}</dd>
            {git.kind==='repository'&&<><dt>Changed files</dt><dd>{git.changedFiles.length}</dd></>}</dl></details></>;
}
export function Dashboard({data,revision}:{data:ProjectOverview;revision:number}){
    // Independent, refresh-on-demand queries; no expensive polling of Git or
    // quality observations. A failed worker query cannot hide other cards.
    const deliveries=useQuery<DeliveryInspection>('/api/deliveries',revision);
    const workers=useQuery<WorkerPoolDiagnostics>('/api/workers',revision);
    const health=useQuery<ProjectHealth>('/api/health',revision);
    const delivery=deliveries.kind==='ready'?deliveries.data:undefined;
    const observation=health.kind==='ready'?health.data:undefined;
    const cards=[
        delivery?verificationCard(delivery,data.git):placeholder('Project verification',deliveries,'#patches'),
        observation?qualityCard(observation.quality,data.git):placeholder('Recorded quality check',health,'#quality'),
        ...delivery?deliveryCards(delivery):[placeholder('Outstanding actions',deliveries,'#patches'),placeholder('Enabled tasks',deliveries,'#tasks')],
        workers.kind==='ready'?workerCard(workers.data):placeholder('Workers available',workers,'#workers'),
        observation?releaseCard(observation.release,data.git):placeholder('Committed changes',health,'#releases')
    ];
    return <><ProjectDetails data={data}/><section aria-label="Project health" className="health-grid">
        {cards.map(value=><Card key={value.label} value={value}/>)}</section>
        {delivery&&!!delivery.tasks.overview.failedScopes.length&&<section className="health-alert" role="alert"><strong>Failed scopes</strong>
            <ul>{delivery.tasks.overview.failedScopes.map((scope,index)=><li key={index}>{scope}</li>)}</ul><a href="#patches">Review patch attention</a></section>}</>;
}
