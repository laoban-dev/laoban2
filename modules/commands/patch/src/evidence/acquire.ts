import {isDocumentObject} from '@laoban/config-discovery';
import {isErrors} from '@laoban/errors';
import {decodeStatus} from '@laoban/session';
import type {StatusRecord} from '@laoban/session';
import type {ScriptCommandServices} from '@laoban/command-script';
import type {DeliveryHistoryRecord} from '../index';
import {wholeProjectRevision,normalisePlannerEvidence} from './adapter';
import {blockedChecks,isCheckObservation} from './check-observations';
import {verificationEvidence} from '../attention';
import type {PlannerEvidence,CheckFact} from './contract';

function recordedStatuses(result:Record<string,unknown>,session:string,invocation:string|undefined):StatusRecord[]|undefined{
    if(!Array.isArray(result.statusObservations))return undefined;
    const rows:StatusRecord[]=[];
    for(const raw of result.statusObservations){
        const decoded=decodeStatus(raw);
        if(isErrors(decoded)||decoded.value.session!==session||!isCheckObservation(decoded.value)||decoded.value.invocationId!==invocation)return undefined;
        rows.push(decoded.value);
    }
    return rows;
}

/** Read immutable invocation evidence once. Older sessions may require the
 * observation journal; new sessions never need to search it for their facts. */
export async function acquirePlannerEvidence(services:ScriptCommandServices,root:string,project:string,
    records:readonly DeliveryHistoryRecord[]):Promise<PlannerEvidence>{
    const files=services.configFiles,paths=files.paths,inspect=files.inspectEntry??files.inspect;
    const whole=new Map<string,string>(),blocked=new Map<string,readonly CheckFact[]>();
    const observed:StatusRecord[]=[],legacy=new Set<string>();
    const read=async(path:string):Promise<unknown>=>await inspect(path)==='file'?JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(await files.readBytes(path))):undefined;
    const checked=new Set(verificationEvidence(records,true).filter(v=>v.state==='passed'||v.state==='failed').map(v=>v.batch?.session??v.session));
    const capture=(result:unknown,session:string,invocation?:string)=>{
        if(!isDocumentObject(result)||result.schema!==1||result.session!==session||result.invocationId!==invocation)return;
        blocked.set(session,blockedChecks(result));
        const rows=recordedStatuses(result,session,invocation);
        if(rows!==undefined){observed.push(...rows);legacy.delete(session);}
    };
    const completed=records.filter(r=>r.completed&&checked.has(r.session));
    const acquire=async(r:DeliveryHistoryRecord)=>{
        legacy.add(r.session);
        const sessionDir=paths.join(root,'.laoban','sessions',r.session);
        try{
            const inv=isDocumentObject(r.invocation)?r.invocation:undefined;
            const meta=isDocumentObject(inv?.metadata)?inv.metadata:undefined;
            if(meta?.command==='check'){
                const covered=wholeProjectRevision(inv);if(covered)whole.set(r.session,covered);
                capture(await read(paths.join(sessionDir,'result.json')),r.session);
                return;
            }
            const directory=paths.join(sessionDir,'invocations');
            if(await inspect(directory)!=='directory')return;
            const children=(await services.cleanup.list(directory)).filter(e=>e.kind==='directory'&&/^\d+-check$/.test(e.name));
            if(children.length!==1)return;
            const child=paths.join(directory,children[0]!.name);
            const raw=await read(paths.join(child,'invocation.json'));
            if(!isDocumentObject(raw)||raw.schema!==1||raw.session!==r.session||raw.invocationId!==children[0]!.name)return;
            const covered=wholeProjectRevision(raw.invocation);if(covered)whole.set(r.session,covered);
            capture(await read(paths.join(child,'result.json')),r.session,children[0]!.name);
        }catch{/* Missing evidence stays unknown. */}
    };
    for(let i=0;i<completed.length;i+=16)await Promise.all(completed.slice(i,i+16).map(acquire));
    if(legacy.size){
        const status=await services.observationSource(paths.join(root,'.laoban')).readStatus();
        if(!isErrors(status))observed.push(...status.value.filter(r=>legacy.has(r.session)));
    }
    return normalisePlannerEvidence(records,observed,project,whole,blocked);
}
