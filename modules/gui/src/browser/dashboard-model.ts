import type {ProjectOverview} from '@laoban/module-discovery';
import {availableWorker} from '@laoban/worker';
import type {WorkerPoolDiagnostics} from '@laoban/worker';
import type {DeliveryInspection} from '../delivery-inspection';
import type {QualityHealth,ReleaseHealth} from '../health-inspection';
import type {Loading} from './query';
import {detailHref} from './navigation';

export interface HealthCard {readonly label:string;readonly value:string;readonly detail:string;readonly href:string;
    readonly tone:'neutral'|'good'|'attention'}
const card=(label:string,value:string,detail:string,href:string,tone:HealthCard['tone']='neutral'):HealthCard=>({label,value,detail,href,tone});
export const placeholder=(label:string,state:Loading<unknown>,href:string)=>card(label,state.kind==='loading'?'Loading…':'Unavailable',
    state.kind==='error'?'Inspection failed; refresh to retry.':'Awaiting recorded evidence.',href);

const cleanAt=(git:ProjectOverview['git'],revision:string|null)=>git.kind==='repository'&&!git.dirty&&revision!==null&&git.commitSha===revision;
const atRevision=(git:ProjectOverview['git'],revision:string)=>git.kind==='repository'&&git.commitSha===revision;
const short=(revision:string)=>revision.slice(0,12);
export function verificationCard(data:DeliveryInspection,git:ProjectOverview['git']):HealthCard{
    const head=data.tasks.head;
    const href=head.session?detailHref('sessions',head.session):'#patches';
    const evidence='Planner observed '+short(head.revision)+' · '+head.check;
    if(head.headMoved||!atRevision(git,head.revision))return card('Project verification','Not current',evidence,href,'attention');
    if(head.dirty||!cleanAt(git,head.revision))return card('Project verification','Working tree unverified',evidence,href,'attention');
    return card('Project verification',head.check.toUpperCase(),evidence,href,head.check==='passed'?'good':'attention');
}
export function deliveryCards(data:DeliveryInspection):HealthCard[]{
    const count=Object.entries(data.patches.actions).filter(([stage])=>stage!=='ignored').reduce((sum,[,rows])=>sum+rows.length,0);
    const enabled=data.threads.filter(thread=>thread.state==='active').length;
    return [card('Outstanding actions',String(count),data.next||'See patch attention and next actions','#patches',count?'attention':'neutral'),
        card('Enabled tasks',String(enabled),'Open development threads; not a measure of live activity.','#tasks')];
}
export function workerCard(data:WorkerPoolDiagnostics):HealthCard{
    const available=data.live.filter(availableWorker).length;
    return card('Workers available',available+' / '+data.live.length,data.summary,'#workers',data.expired.length?'attention':'neutral');
}
export function qualityCard(data:QualityHealth,git:ProjectOverview['git']):HealthCard{
    if(data.kind==='unavailable')return card('Recorded quality check','Unavailable','No unique recorded workspace measurement.','#quality');
    const current=cleanAt(git,data.verifiedRevision);
    return card('Recorded quality check',data.succeeded?'Passed':'Failed',
        (current?'Verified at current clean HEAD':'Not verified for current tree')+' · '+data.finishedAt,
        detailHref('sessions',data.session),current&&data.succeeded?'good':'attention');
}
export function releaseCard(data:ReleaseHealth,git:ProjectOverview['git']):HealthCard{
    if(data.kind==='unavailable')return card('Committed changes','Unavailable','Local release history unavailable.','#releases');
    const boundary=data.baseline?'Since '+data.baseline:'No reachable local release tag';
    const caveats=[!data.complete?'Incomplete history':'',data.alternatives.length?'Other ancestral baselines: '+data.alternatives.join(', '):'',
        !atRevision(git,data.head)?'HEAD differs from project observation':''].filter(Boolean);
    return card('Committed changes',String(data.commits),[boundary,'Local tags only, not publication',...caveats].join(' · '),'#releases',caveats.length?'attention':'neutral');
}
