import {isDocumentObject} from '@laoban/config-discovery';
import {isErrors} from '@laoban/errors';
import type {ScriptCommandServices} from '@laoban/command-script';
import type {DeliveryHistoryRecord} from '../index';
import {wholeProjectRevision,normalisePlannerEvidence} from './adapter';
import {blockedChecks} from './check-observations';
import type {PlannerEvidence,CheckFact} from './contract';

/** Read only existing session documents and observation history. Coverage is
 * accepted from a unique check invocation; never assume all=true means build. */
export async function acquirePlannerEvidence(services:ScriptCommandServices,root:string,project:string,
    records:readonly DeliveryHistoryRecord[]):Promise<PlannerEvidence>{
    const files=services.configFiles,paths=files.paths,inspect=files.inspectEntry??files.inspect;
    const status=await services.observationSource(paths.join(root,'.laoban')).readStatus();
    const whole=new Map<string,string>(),blocked=new Map<string,readonly CheckFact[]>();
    const read=async(path:string):Promise<unknown>=>await inspect(path)==='file'?JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(await files.readBytes(path))):undefined;
    for(const r of records){
        if(!r.completed)continue;
        const sessionDir=paths.join(root,'.laoban','sessions',r.session);
        try{
            const inv=isDocumentObject(r.invocation)?r.invocation:undefined;
            const meta=isDocumentObject(inv?.metadata)?inv.metadata:undefined;
            if(meta?.command==='check'){
                const covered=wholeProjectRevision(inv);if(covered)whole.set(r.session,covered);
                const result=await read(paths.join(sessionDir,'result.json'));
                if(isDocumentObject(result)&&result.schema===1&&result.session===r.session)blocked.set(r.session,blockedChecks(result));
                continue;
            }
            const directory=paths.join(sessionDir,'invocations');
            if(await inspect(directory)!=='directory')continue;
            const children=(await services.cleanup.list(directory)).filter(e=>e.kind==='directory'&&/^\d+-check$/.test(e.name));
            if(children.length!==1)continue;
            const child=paths.join(directory,children[0]!.name);
            const raw=await read(paths.join(child,'invocation.json'));
            if(!isDocumentObject(raw)||raw.schema!==1||raw.session!==r.session||raw.invocationId!==children[0]!.name)continue;
            const covered=wholeProjectRevision(raw.invocation);if(covered)whole.set(r.session,covered);
            const result=await read(paths.join(child,'result.json'));
            if(isDocumentObject(result)&&result.schema===1&&result.session===r.session&&result.invocationId===children[0]!.name)blocked.set(r.session,blockedChecks(result));
        }catch{/* Missing coverage is not whole-project coverage. */}
    }
    return normalisePlannerEvidence(records,isErrors(status)?[]:status.value,project,whole,blocked);
}
