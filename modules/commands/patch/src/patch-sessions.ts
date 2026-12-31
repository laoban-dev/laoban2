import {acquirePlannerEvidence} from './evidence/acquire';
import {reportOutcome} from '@laoban/command-support';
import {isDocumentObject} from '@laoban/config-discovery';
import {value,makeErrorFromException} from '@laoban/errors';
import {compileSessionQuery,historyTable} from '@laoban/command-history';
import type {PatchServices,DeliveryHistoryRecord} from './index';
import type {PreparedTaskHandover} from './task-handover';
import {batchLabel,readVerificationBatch} from './delivery/verification-batch';
import {parseManifest} from './delivery/manifest';
import {legacyNumbers,parsePatchIds} from './patch-ids';
import {taskPatches,recordedDelivery} from './task-activity';
import {positive} from './delivery/validation';
import type {GitSnapshot} from '@laoban/module-discovery';
import {defaultSessionRecording,runSession,selectSessionHistory} from '@laoban/session';
import type {SessionDataAccess,SessionHistoryReadOptions} from '@laoban/session';
import type {ScriptCommandServices} from '@laoban/command-script';

// Delivery bookkeeping is ordinary session evidence, not a second history store.
export function patchSessions(services:ScriptCommandServices & Pick<PatchServices,'patchAccess'> & {readonly sessionData:SessionDataAccess}):Pick<PatchServices,'recordDelivery'|'recordTaskHandover'|'recordResolution'|'deliveryHistory'|'verifyPatch'|'readDeliverySessions'|'readPlannerEvidence'|'persistLegacyPatchNumbers'>{
    const snapshot=async(root:string):Promise<GitSnapshot>=>{
        try{return await services.gitSnapshot?.(root)??{kind:'unavailable',reason:'No Git snapshot source'};}
        catch{return {kind:'unavailable',reason:'Git snapshot unavailable'};}
    };
    const readDeliverySessions=async(root:string,project?:string,gitDirectory?:string,options?:SessionHistoryReadOptions):Promise<readonly DeliveryHistoryRecord[]>=>{
        // Read the old counter before its session evidence: a concurrent
        // migration may only replace it after recording every assignment.
        const reserved=project?legacyNumbers(parsePatchIds(await services.patchAccess.readPatchIds(root,gitDirectory))):undefined;
        const records=reportOutcome(await services.sessionData.history(root,options),services.error);
        const rows=await Promise.all(records.map(async(record):Promise<DeliveryHistoryRecord>=>{
            const completedDelivery=recordedDelivery(record);
            if(!completedDelivery&&(!/-patch-(receive|verify|commit)$/.test(record.session)||record.completed!==null))return record;
            try{
                const {active,events}=await services.sessionData.activity(root,record.session,record.completed===null&&!record.timedOut);
                let live:Record<string,unknown>|undefined,migrated:number|undefined;
                for(const e of events){
                    if(isDocumentObject(e)&&e.kind==='delivery-progress'&&isDocumentObject(e.delivery))live=e.delivery;
                    if(isDocumentObject(e)&&e.kind==='patch-number-migrated'&&positive(e.number))migrated=e.number;
                }
                const delivery=completedDelivery??live;
                const row=record.completed===null?{...record,...(active&&!record.timedOut?{active}:{}),...(live?{liveDelivery:live}:{})}:record;
                return delivery&&migrated!==undefined?withNumber(row,migrated):row;
            }catch{return record;}
        }));
        if(!project||!reserved)return rows;
        const numbers=new Map(taskPatches(rows,parseManifest,project,reserved).map(p=>[p.session,p.number]));
        return rows.map(r=>{const number=numbers.get(r.session);return number===undefined?r:withNumber(r,number);});
    };
    const withNumber=(r:DeliveryHistoryRecord,number:number):DeliveryHistoryRecord=>{
        const d=recordedDelivery(r);if(!d)return r;
        const delivery={...d,patchNumber:number};
        return r.liveDelivery?{...r,liveDelivery:delivery}:{...r,completionMetadata:{...r.completionMetadata as object,delivery}};
    };
    return {
        readDeliverySessions,
        persistLegacyPatchNumbers:async(root,history)=>{
            const store=services.sessionStores(services.configFiles.paths.join(root,'.laoban','sessions')).sessions;
            for(const p of history)await store.appendEvent(p.session,{kind:'patch-number-migrated',number:p.number});
            // A truncated trailing event can prevent an append from being
            // readable. Verify the exact assignment before dropping the map.
            const rows=new Map((await readDeliverySessions(root)).map(r=>[r.session,r]));
            for(const p of history){
                const row=rows.get(p.session);
                if(!row||recordedDelivery(row)?.patchNumber!==p.number)throw Error('Unable to persist patch number in session '+p.session+'; retry migration');
            }
        },
        readPlannerEvidence:async(root,project,records,gitDirectory,assessments)=>acquirePlannerEvidence(services,root,project,records??await readDeliverySessions(root,project,gitDirectory),assessments),
        recordDelivery:async(root,action,result,work)=>{
            const store=services.sessionStores(services.configFiles.paths.join(root,'.laoban','sessions')).sessions;
            const git=await snapshot(root);
            let failure:unknown,failed=false;
            const session=reportOutcome(await runSession(store,{...defaultSessionRecording,events:true},
                {request:{name:action==='ignore'?'task':'patch'},args:[action],metadata:{command:action==='ignore'?'task':'patch',git}},undefined,
                async session=>{
                    try{const update=()=>session.event({kind:'delivery-progress',delivery:{...result}});await update();await work({id:session.id,rootCommand:session.rootCommand??'patch-'+action,update});}
                    catch(e){failed=true;failure=e;}
                    return {commands:failed?makeErrorFromException('Patch '+action,failure):value({succeeded:true}),evidence:[]};
                },undefined,(action==='ignore'?'task-':'patch-')+action,{completionMetadata:async()=>({git:await snapshot(root),delivery:result})}),services.error);
            reportOutcome(session.finalisation,services.error);
            if(failed)throw failure;
            if(!session.succeeded)throw Error('Delivery session evidence could not be recorded');
        },
        recordTaskHandover:async(root,task,action,clock,work)=>{
            const store=services.sessionStores(services.configFiles.paths.join(root,'.laoban','sessions')).sessions;
            const taskIdentity={project:task.project,thread:{id:task.id,title:task.title},action};
            const git=await snapshot(root);
            let prepared:PreparedTaskHandover|undefined;
            const session=reportOutcome(await runSession(store,defaultSessionRecording,
                {request:{name:'task'},args:[action,task.id],metadata:{command:'task',git,taskHandover:taskIdentity}},undefined,
                async()=>{
                    try{prepared=await work();return {commands:value({succeeded:true}),evidence:[]};}
                    catch(e){return {commands:makeErrorFromException('Task '+action,e),evidence:[]};}
                },clock,'task-'+action,{completionMetadata:async()=>({git:await snapshot(root),
                    taskHandover:{...taskIdentity,...(prepared?{archive:prepared.archive}:{})}})}),services.error);
            reportOutcome(session.finalisation,services.error);
            reportOutcome(session.commands,services.error);
            if(!session.succeeded||!prepared)throw Error('Task handover session evidence could not be recorded');
            return prepared;
        },
        recordResolution:async(root,result,work)=>{
            const action=result.noChange?'no-change':result.ignored?'ignore':'resolve';
            const store=services.sessionStores(services.configFiles.paths.join(root,'.laoban','sessions')).sessions;
            const git=await snapshot(root);
            let failure:unknown,failed=false;
            const session=reportOutcome(await runSession(store,{...defaultSessionRecording,events:true},
                {request:{name:'task'},args:[action,String(result.number)],metadata:{command:'task',git}},undefined,
                async session=>{
                    try{await session.event({kind:result.noChange?'resolution-no-change':result.ignored?'resolution-ignored':'resolution-requested',resolution:{...result}});await work(session.id);}
                    catch(e){failed=true;failure=e;}
                    return {commands:failed?makeErrorFromException('Task '+action,failure):value({succeeded:true}),evidence:[]};
                },undefined,'task-'+action,{completionMetadata:async()=>({git:await snapshot(root),resolution:result})}),services.error);
            reportOutcome(session.finalisation,services.error);
            if(failed)throw failure;
            if(!session.succeeded)throw Error('Resolution session evidence could not be recorded');
        },
        verifyPatch:async(context,directory,onSession,parentSession,failureContext,forceWorker)=>{
            const root=await services.configFiles.canonicalPath(directory);
            // Parent membership is invocation-local; no process-global state or alternate checkout.
            await services.scriptExecutor(context,{...services,exclusiveValidationOutput:!forceWorker,inheritedSession:()=>({root,session:parentSession.id,rootCommand:parentSession.rootCommand,parentInstance:'patch-delivery'})},
                {name:'check'},[],{directory,all:true,...(forceWorker?{worker:true}:{local:true})},onSession,failureContext);
        },
        deliveryHistory:async(root,options,project,gitDirectory)=>{
            const query=reportOutcome(compileSessionQuery(options.last===undefined?options:{...options,all:false}),services.error);
            const records=await readDeliverySessions(root,project,gitDirectory);
            return formatDeliveryHistory(root,project,records,options,query.count);
        }
    };
}


/** History presentation consumes session records, not a second Git traversal. */
export function formatDeliveryHistory(root:string,project:string,records:readonly DeliveryHistoryRecord[],options:{failed?:boolean;json?:boolean},count:number|null):string{
    const numbers=new Map(taskPatches(records,parseManifest,project).map(p=>[p.session,p.number]));
    const rows=selectSessionHistory(records,r=>{
        const d=r.liveDelivery??(isDocumentObject(r.completionMetadata)?r.completionMetadata.delivery:undefined);
        return isDocumentObject(d)&&typeof d.filename==='string'&&(!options.failed||r.succeeded===false);
    },count).map(r=>{
        const d=r.liveDelivery??(r.completionMetadata as {delivery:Record<string,unknown>}).delivery;
        const manifest=isDocumentObject(d.manifest)?d.manifest:undefined,thread=isDocumentObject(manifest?.thread)?manifest.thread:undefined;
        return {session:r.session,number:numbers.get(r.session)??null,filename:d.filename as string,revision:typeof d.revision==='string'?d.revision:null,
            patchCheck:typeof d.patchCheck==='boolean'?d.patchCheck:null,check:typeof d.check==='boolean'?d.check:null,
            headMoved:d.headMoved===true,task:typeof thread?.title==='string'?thread.title:null,thread:typeof thread?.id==='string'?thread.id:null,
            ...(Array.isArray(manifest?.resolves)&&manifest.resolves.length?{resolves:manifest.resolves}:{}),
            batch:readVerificationBatch(d.batch),phase:r.timedOut?'timed-out':d.ignoredPresent===true&&r.succeeded===true?'ignored — present':r.liveDelivery&&typeof d.phase==='string'?d.phase:null,worker:typeof d.worker==='string'?d.worker:null};
    });
    const yesNo=(v:boolean|null)=>v===null?'—':v?'yes':'no';
    if(options.json)return JSON.stringify({root,rows},null,2)+'\n';
    const withResolutions=rows.some(r=>r.resolves?.length);
    return rows.length?historyTable([['#','PATCH FILE','TASK','GIT COMMIT','PATCH CHECK','LAOBAN CHECK','SESSION',...(withResolutions?['RESOLVES']:[])],...rows.map(r=>[
        String(r.number??'—'),r.filename,r.task??r.thread??'—',r.revision?.slice(0,12)??'—',yesNo(r.patchCheck),(r.phase??yesNo(r.check))+(r.batch?' ('+batchLabel(r.batch,r.session)+')':'')+(r.headMoved?' (HEAD moved)':'')+(r.phase&&r.worker?' ('+r.worker+')':''),r.session,...(withResolutions?[r.resolves?.filter(isDocumentObject).map(x=>'#'+String(x.number)).join(', ')||'—']:[])
    ])]):'No recorded deliveries\n';
}
