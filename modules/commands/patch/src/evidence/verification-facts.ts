import {isDocumentObject} from '@laoban/config-discovery';
import {isGitSnapshot} from '@laoban/module-discovery';
import type {Evidence} from '@laoban/module-discovery';
import type {StatusRecord} from '@laoban/session';
import type {DeliveryHistoryRecord} from '../index';
import {recordedDelivery} from '../task-activity';
import type {TaskPatch} from '../task-activity';
import {parseManifest} from '../delivery/manifest';
import {sha} from '../delivery/validation';
import {checkedRevision,verificationEvidence,completedDeliveryCheck} from '../attention';
import type {Verification,VerificationState} from '../attention';
import {checkObservations} from './check-observations';
import type {CheckFact,DeliveryIdentity,IntegrationFact,TaskIdentity,VerificationFact} from './contract';

interface VerificationSources {
    readonly records:readonly DeliveryHistoryRecord[];
    readonly observations:readonly StatusRecord[];
    readonly project:string;
    readonly bySession:ReadonlyMap<string,DeliveryHistoryRecord>;
    readonly patchBySession:ReadonlyMap<string,TaskPatch>;
    readonly taskByKey:ReadonlyMap<string,TaskIdentity>;
    readonly wholeProjectSessions:ReadonlyMap<string,string>;
    readonly blockedBySession:ReadonlyMap<string,readonly CheckFact[]>;
}

function cleanRevision(value:unknown):string|undefined{
    if(isGitSnapshot(value)&&value.kind==='repository'&&!value.dirty&&sha(value.commitSha))return value.commitSha;
}

/** Only explicit coverage acquired by the actual invocation counts. Older
 * sessions and worker results without invocation metadata stay unknown. */
export function wholeProjectRevision(invocation:unknown):string|undefined{
    if(!isDocumentObject(invocation)||!isDocumentObject(invocation.metadata))return;
    const m=invocation.metadata;
    if(m.command==='check'&&m.wholeProject===true)return cleanRevision(m.git);
}

function allowsVerification(record:DeliveryHistoryRecord,project:string):boolean{
    const d=recordedDelivery(record);
    if(!d?.manifest)return true;
    try{return parseManifest(d.manifest).project===project;}catch{return false;}
}

/** Intermediate batch members cannot supply the owner's observation. */
function ownerSession(v:Verification):string|undefined{
    return v.batch&&v.session!==v.batch.session?undefined:v.session;
}

function pinnedRevision(delivery:Readonly<Record<string,unknown>>|undefined,owner:DeliveryHistoryRecord|undefined,revision:string):boolean{
    if(!delivery)return true;
    if(delivery.headMoved!==false)return false;
    if(delivery.workerDispatch===true)return delivery.workerRevision===revision;
    const completion=isDocumentObject(owner?.completionMetadata)?owner.completionMetadata.git:undefined;
    return !!completedDeliveryCheck(delivery)||cleanRevision(completion)===revision;
}

const definitive=(outcome:VerificationState):boolean=>outcome==='passed'||outcome==='failed';
interface OutcomeEvidence {readonly state:VerificationState;readonly pinned:boolean;readonly finalised:boolean}
type OutcomeRule=readonly [matches:(e:OutcomeEvidence)=>boolean,outcome:VerificationState];
// First matching rule wins. Definitive results must be pinned; an explicitly
// inconclusive result must not be overwritten by a completion or timeout.
const outcomeRules:readonly OutcomeRule[]=[
    [e=>e.state==='passed'&&e.pinned,'passed'],
    [e=>e.state==='failed'&&e.pinned,'failed'],
    [e=>definitive(e.state)||e.state==='inconclusive','inconclusive'],
    [e=>e.finalised,'unverified']
];
export const verificationOutcome=(e:OutcomeEvidence):VerificationState=>outcomeRules.find(([matches])=>matches(e))?.[1]??'pending';

function deliveryIdentity(patch:TaskPatch|undefined,revision:string,taskByKey:ReadonlyMap<string,TaskIdentity>):DeliveryIdentity|undefined{
    if(!patch||patch.revision!==revision)return undefined;
    const task=patch.manifest?.thread??taskByKey.get(patch.key);
    return {session:patch.session,key:patch.key,number:patch.number,...(task?{task}:{})};
}

function wholeProjectCoverage(s:VerificationSources,session:string,revision:string,pinned:boolean,delivery:Readonly<Record<string,unknown>>|undefined):boolean{
    // An explicit acquired scope has precedence over the recorded receipt.
    return s.wholeProjectSessions.get(session)===revision||
        pinned&&delivery?.verificationScope==='whole-project'&&!s.wholeProjectSessions.has(session);
}

function observedChecks(s:VerificationSources,session:string,outcome:VerificationState):Evidence<readonly CheckFact[]>{
    const observed=checkObservations(s.observations,session,s.project),blocked=s.blockedBySession.get(session)??[];
    if(!definitive(outcome))return {kind:'missing',reasons:['No definitive revision observation']};
    return blocked.length?{kind:'known',value:[...(observed.kind==='known'?observed.value:[]),...blocked]}:observed;
}

function verificationFact(s:VerificationSources,v:Verification,session:string,revision:string):VerificationFact{
    const owner=s.bySession.get(session),delivery=owner&&recordedDelivery(owner);
    const pinned=pinnedRevision(delivery,owner,revision);
    const outcome=verificationOutcome({state:v.state,pinned,finalised:!!(owner?.completed||owner?.timedOut)});
    const identity=deliveryIdentity(s.patchBySession.get(session),revision,s.taskByKey);
    return {session,revision,...(identity?{delivery:identity}:{}),...(v.batch?{batch:v.batch}:{}),
        completed:v.completed??owner?.completed??null,outcome,wholeProject:wholeProjectCoverage(s,session,revision,pinned,delivery),
        checks:observedChecks(s,session,outcome)};
}

function unfinishedCheck(r:DeliveryHistoryRecord):VerificationFact|undefined{
    if(!r.active||r.completed||r.timedOut)return undefined;
    const inv=isDocumentObject(r.invocation)?r.invocation:undefined;
    const meta=isDocumentObject(inv?.metadata)?inv.metadata:undefined;
    const revision=meta?.command==='check'?cleanRevision(meta.git):undefined;
    return revision?{session:r.session,revision,completed:null,outcome:'pending',wholeProject:false,
        checks:{kind:'missing',reasons:['Check has no completed result']}}:undefined;
}

function unfinishedIntegration(i:IntegrationFact,owner:DeliveryHistoryRecord|undefined):VerificationFact|undefined{
    if(owner?.completed)return undefined;
    return {session:i.session,revision:i.revision,completed:null,outcome:owner?.timedOut?'unverified':'pending',wholeProject:false,
        checks:{kind:'missing',reasons:[owner?.timedOut?'Session timed out without completion evidence':'Integration not finalised']}};
}

const factKey=(v:Pick<VerificationFact,'session'|'revision'>)=>v.session+'/'+v.revision;

/** Preserve the evidence order and replacement precedence: first owner
 * observation per revision, then active standalone checks, then missing
 * integration observations only. The map is local, never a caller's state. */
export function normaliseVerificationFacts(s:VerificationSources,integrations:readonly IntegrationFact[]):VerificationFact[]{
    const facts=new Map<string,VerificationFact>();
    const allowed=s.records.filter(r=>allowsVerification(r,s.project));
    for(const v of verificationEvidence(allowed,true)){
        const session=ownerSession(v);
        if(!session)continue;
        const revision=checkedRevision(v),key=factKey({session,revision});
        if(!facts.has(key))facts.set(key,verificationFact(s,v,session,revision));
    }
    for(const r of s.records){
        const pending=unfinishedCheck(r);
        if(pending)facts.set(factKey(pending),pending);
    }
    for(const i of integrations){
        const key=factKey(i);
        if(facts.has(key))continue;
        const pending=unfinishedIntegration(i,s.bySession.get(i.session));
        if(pending)facts.set(key,pending);
    }
    return [...facts.values()];
}
