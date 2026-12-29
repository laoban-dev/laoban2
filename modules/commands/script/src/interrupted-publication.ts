import {isDocumentObject} from '@laoban/config-discovery';
import {errors,isValue,value} from '@laoban/errors';
import type {ErrorsOr} from '@laoban/errors';
import type {GitSnapshot} from '@laoban/module-discovery';
import {releaseVersion} from '@laoban/script-config';
import {decodeSessionHistory,validObservationSession} from '@laoban/session';
import type {SessionDataAccess} from '@laoban/session';
import {cleanupAdvice,phases,publicationPhase,tagAdvice,uploadAdvice} from './publication-lifecycle';
import type {Phase} from './publication-lifecycle';
import {isRecoveryScript,recordedUpload,releaseRevision} from './publication-recovery';

type InspectedScript='publish'|'publishPackages'|'tagRelease';
type State='completed'|'failed'|'started'|'unobserved';
interface PhaseEvidence {readonly phase:Phase;readonly states:readonly State[]}

/** Join the persisted physical command IDs, not current configuration or logs.
 * Missing events mean unobserved, never proof that a command did not run. */
export function publicationJournal(script:InspectedScript,plan:unknown,events:readonly unknown[]):readonly PhaseEvidence[]|undefined{
    if(!isDocumentObject(plan)||!Array.isArray(plan.nodes))return undefined;
    const nodes=new Map<string,Phase>();
    let previous=-1;
    for(const node of plan.nodes){
        if(!isDocumentObject(node)||typeof node.id!=='string'||nodes.has(node.id)||node.rootScript!==script||
            !Array.isArray(node.path)||!isDocumentObject(node.action)||node.action.kind!=='ready'||
            typeof node.action.command!=='string'||typeof node.action.executor!=='string')return undefined;
        const leaf=node.path.at(-1);
        if(node.path.length&&(!isDocumentObject(leaf)||typeof leaf.script!=='string'))return undefined;
        const phase=publicationPhase(isDocumentObject(leaf)?String(leaf.script):script,node.action.executor,node.action.command);
        if(!phase||phases.indexOf(phase)<previous)return undefined;
        previous=phases.indexOf(phase);
        nodes.set(node.id,phase);
    }
    const required:readonly Phase[]=script==='publish'?phases:script==='publishPackages'?['Preflight','Package upload']:['Tag and push'];
    const present=[...new Set(nodes.values())];
    if(present.length!==required.length||required.some(p=>!present.includes(p)))return undefined;
    const states=new Map<string,State>();
    for(const event of events){
        if(!isDocumentObject(event)||event.kind!=='started'&&event.kind!=='completed')continue;
        if(typeof event.instance!=='string'||!nodes.has(event.instance))return undefined;
        const prior=states.get(event.instance);
        if(event.kind==='started'){
            if(prior)return undefined;
            states.set(event.instance,'started');continue;
        }
        if(prior==='completed'||prior==='failed')return undefined;
        const state=commandState(event.command);
        if(!state)return undefined;
        states.set(event.instance,state);
    }
    return present.map(phase=>({phase,states:[...nodes].filter(([,p])=>p===phase).map(([id])=>states.get(id)??'unobserved')}));
}
function commandState(command:unknown):'completed'|'failed'|undefined{
    if(!isDocumentObject(command))return undefined;
    if(Array.isArray(command.errors)&&command.errors.length&&command.errors.every(e=>typeof e==='string'))return 'failed';
    if(!isDocumentObject(command.value))return undefined;
    if(command.value.kind==='completed')return 'completed';
    if(command.value.kind==='exited'&&typeof command.value.code==='number')return command.value.code===0?'completed':'failed';
    return undefined;
}
const labels:Readonly<Record<State,string>>={completed:'completed',failed:'failed',started:'started, no completion recorded',unobserved:'no start recorded'};
const phaseLine=({phase,states}:PhaseEvidence)=>phase+': '+(Object.keys(labels) as State[]).flatMap(state=>{
    const count=states.filter(s=>s===state).length;
    return count?[count+' '+labels[state]]:[];
}).join('; ');

function nextSteps(script:InspectedScript,rows:readonly PhaseEvidence[]|undefined,session:string,version:string|undefined,matching:boolean,upload:'completed'|'started'|undefined):string[]{
    const observed=(phase:Phase)=>rows?.some(r=>r.phase===phase&&r.states.some(s=>s!=='unobserved'));
    const completed=(phase:Phase)=>rows?.some(r=>r.phase===phase&&r.states.every(s=>s==='completed'));
    if(!rows||!upload&&!rows.some(r=>r.states.some(s=>s!=='unobserved')))
        return ['Insufficient phase evidence. Inspect the logs, Git, registry and tags before choosing a recovery operation.'];
    if(completed('Tag and push')){
        if(script==='publish'&&completed('Cleanup'))return ['Tagging and cleanup completed in the journal; verify the registry and remote tag. Do not repeat publication.'];
        return matching?[cleanupAdvice]:['Tagging completed. Do not repeat publication. Confirm the remote tag and return to the original release checkout before considering cleanup.'];
    }
    if(observed('Cleanup'))return ['Cleanup may have begun. Inspect the remote tag and remaining artifacts; do not repeat publication.'];
    if(observed('Tag and push')||completed('Package upload')||upload==='completed')
        return ['Upload may have completed and tagging may be partial. Do not repeat uploads just to repair a tag.',
            ...(matching?[tagAdvice(session)]:['Inspect local and remote tags. No tag retry is advised until the original release commit is established and checked out.'])];
    if(observed('Package upload')||upload==='started'||script==='publishPackages'&&observed('Preflight'))
        return ['Package upload may be partial. Retain the original dist artifacts and inspect registry visibility and tags.',
            ...(matching?[uploadAdvice(session,version)]:['No upload retry is advised until the original release commit is established and checked out.'])];
    if(observed('Commit and push'))
        return ['A commit or push may have succeeded. Inspect HEAD, origin, the registry and tags. Before restarting publish, confirm no packages were uploaded.'];
    return ['Preparation or preflight may have been interrupted. Inspect Git and artifacts; confirm no packages were uploaded and no release tag exists before restarting publish.'];
}

/** A diagnostic projection only: never allocate a session or dispatch release
 * commands. A stale active marker is possible after a hard interruption. */
export async function inspectInterruptedPublication(data:SessionDataAccess,root:string,session:string,git:GitSnapshot):Promise<ErrorsOr<string>>{
    if(!validObservationSession(session))return errors('Invalid original release session identifier');
    const invocation=await data.invocation(root,session);
    const meta=isDocumentObject(invocation)&&isDocumentObject(invocation.metadata)?invocation.metadata:undefined;
    const script=meta?.command;
    if(typeof script!=='string'||script!=='publish'&&!isRecoveryScript(script))return errors('Session '+session+' is not a recorded publish, publishPackages or tagRelease invocation');
    const final=await data.result(root,session);
    const lines=['Release session: '+session+' ('+script+')'];
    const decoded=decodeSessionHistory(session,undefined,final);
    const succeeded=isValue(decoded)?decoded.value.succeeded:null;
    if(succeeded===true)return value([...lines,'Session completed successfully. No interrupted-session recovery is needed.'].join('\n')+'\n');
    const [plan,activity]=await Promise.all([data.plan(root,session),data.activity(root,session,true)]);
    const journal=publicationJournal(script,plan,activity.events);
    const source=script==='tagRelease'&&isDocumentObject(meta?.selection)&&validObservationSession(meta.selection.session)?meta.selection.session:session;
    let expected:string|undefined,upload:'completed'|'started'|undefined;
    try{
        if(script==='publish'){
            const child=await recordedUpload(data,root,session);
            if(child){
                expected=child.revision;upload='started';
                const result=await data.result(root,session,child.id);
                if(isDocumentObject(result)&&result.schema===1&&result.session===session&&result.invocationId===child.id&&
                    result.rootCommand==='publish'){
                    const childResult=decodeSessionHistory(session,undefined,result);
                    if(isValue(childResult)&&childResult.value.succeeded===true)upload='completed';
                }
            }
        }else expected=await releaseRevision(data,root,source,script==='tagRelease'?'tagRelease':'publishPackages');
    }catch{/* Missing evidence stays unknown. */}
    const current=git.kind==='repository'?git.commitSha:undefined;
    const matching=!!expected&&expected===current;
    const versionResult=typeof meta?.releaseVersion==='string'?releaseVersion(meta.releaseVersion):undefined;
    const version=versionResult&&'value' in versionResult?versionResult.value:undefined;
    lines.push(succeeded===false?'Session has a final failure result. Use laoban admin log --failure --session '+session+' for the recorded diagnosis.':
        'No final result recorded; the release may have been interrupted.',
        ...(activity.active?['An active marker remains. The process may still be running, or the marker may be stale.']:[]),
        'Before retrying, confirm the original release process and its children have stopped.',
        ...(version?['Release version: '+version]:[]),
        'Recorded release commit: '+(expected??'unavailable'),
        'Current HEAD: '+(current??'unavailable'),
        ...(expected&&!matching?['HEAD does not match the recorded release commit. Do not resume on this revision.']:[]),
        ...(journal?['Recorded phase evidence:',...journal.map(row=>'  '+phaseLine(row))]:['Phase evidence unavailable or incomplete; the original plan or journal cannot establish the release sequence.']),
        ...(upload?['Nested upload invocation: '+(upload==='completed'?'completed successfully':'started; successful completion not established')]:[]),
        'Next steps:',...nextSteps(script,journal,source,version,matching,upload),
        ...(version?['Read-only registry check: laoban verifyPublish --version '+version]:[]),
        'Logs: laoban admin log --session '+session,
        'Inspection only. No release commands were run.');
    return value(lines.join('\n')+'\n');
}
