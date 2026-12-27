import {acquirePlannerEvidence} from './evidence/acquire';
import {reportOutcome} from '@laoban/command-support';
import {isDocumentObject} from '@laoban/config-discovery';
import {value,makeErrorFromException} from '@laoban/errors';
import {compileSessionQuery,historyTable} from '@laoban/command-history';
import type {PatchServices,DeliveryHistoryRecord} from './index';
import {batchLabel,readVerificationBatch} from './delivery/verification-batch';
import {parseManifest} from './delivery/manifest';
import {parsePatchIds} from './patch-ids';
import {taskPatches,recordedDelivery} from './task-activity';
import type {GitSnapshot} from '@laoban/module-discovery';
import {defaultSessionRecording,readSessionHistory,runSession,selectSessionHistory} from '@laoban/session';
import type {ScriptCommandServices} from '@laoban/command-script';

// Delivery bookkeeping is ordinary session evidence, not a second history store.
export function patchSessions(services:ScriptCommandServices & Pick<PatchServices,'patchAccess'>):Pick<PatchServices,'recordDelivery'|'recordResolution'|'deliveryHistory'|'verifyPatch'|'readDeliverySessions'|'readPlannerEvidence'>{
    const snapshot=async(root:string):Promise<GitSnapshot>=>{
        try{return await services.gitSnapshot?.(root)??{kind:'unavailable',reason:'No Git snapshot source'};}
        catch{return {kind:'unavailable',reason:'Git snapshot unavailable'};}
    };
    const readDeliverySessions=async(root:string,project?:string):Promise<readonly DeliveryHistoryRecord[]>=>{
        const files=services.configFiles,paths=files.paths;
        const records=reportOutcome(await readSessionHistory({paths,inspect:files.inspectEntry??files.inspect,
            readBytes:files.readBytes,list:directory=>services.cleanup.list(directory)},root),services.error);
        const inspect=files.inspectEntry??files.inspect;
        const rows=await Promise.all(records.map(async(record):Promise<DeliveryHistoryRecord>=>{
            if(record.completed!==null)return record;
            const directory=paths.join(root,'.laoban','sessions',record.session);
            try{
                if(await inspect(paths.join(directory,'.active'))!=='file')return record;
                const eventFile=paths.join(directory,'events.jsonl');
                if(await inspect(eventFile)!=='file')return {...record,active:true};
                let live:Record<string,unknown>|undefined;
                for(const line of new TextDecoder().decode(await files.readBytes(eventFile)).split('\n')){
                    try{const e:unknown=JSON.parse(line);if(isDocumentObject(e)&&e.kind==='delivery-progress'&&isDocumentObject(e.delivery))live=e.delivery;}
                    catch{/* An incomplete trailing event is not evidence. */}
                }
                return {...record,active:true,...(live?{liveDelivery:live}:{})};
            }catch{return record;}
        }));
        if(!project)return rows;
        const registry=parsePatchIds(await services.patchAccess.readPatchIds(root));
        if(!registry)return rows;
        // One common read boundary for status, history, planner and resolution.
        const numbers=new Map(taskPatches(rows,parseManifest,project,registry.numbers).map(p=>[p.session,p.number]));
        return rows.map(r=>{
            const d=recordedDelivery(r),number=numbers.get(r.session);
            if(!d||number===undefined)return r;
            const normalised={...d,patchNumber:number};
            return r.liveDelivery?{...r,liveDelivery:normalised}:{...r,completionMetadata:{...r.completionMetadata as object,delivery:normalised}};
        });
    };
    return {
        readDeliverySessions,
        readPlannerEvidence:async(root,project,records)=>acquirePlannerEvidence(services,root,project,records??await readDeliverySessions(root,project)),
        recordDelivery:async(root,action,result,work)=>{
            const store=services.sessionStores(services.configFiles.paths.join(root,'.laoban','sessions')).sessions;
            const git=await snapshot(root);
            let failure:unknown,failed=false;
            const session=reportOutcome(await runSession(store,{...defaultSessionRecording,events:true},
                {request:{name:'patch'},args:[action],metadata:{command:'patch',git}},undefined,
                async session=>{
                    try{const update=()=>session.event({kind:'delivery-progress',delivery:{...result}});await update();await work({id:session.id,rootCommand:session.rootCommand??'patch-'+action,update});}
                    catch(e){failed=true;failure=e;}
                    return {commands:failed?makeErrorFromException('Patch '+action,failure):value({succeeded:true}),evidence:[]};
                },undefined,'patch-'+action,{completionMetadata:async()=>({git:await snapshot(root),delivery:result})}),services.error);
            reportOutcome(session.finalisation,services.error);
            if(failed)throw failure;
            if(!session.succeeded)throw Error('Delivery session evidence could not be recorded');
        },
        recordResolution:async(root,result,work)=>{
            const action=result.ignored?'ignore':'resolve';
            const store=services.sessionStores(services.configFiles.paths.join(root,'.laoban','sessions')).sessions;
            const git=await snapshot(root);
            let failure:unknown,failed=false;
            const session=reportOutcome(await runSession(store,{...defaultSessionRecording,events:true},
                {request:{name:'task'},args:[action,String(result.number)],metadata:{command:'task',git}},undefined,
                async session=>{
                    try{await session.event({kind:result.ignored?'resolution-ignored':'resolution-requested',resolution:{...result}});await work(session.id);}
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
            await services.scriptExecutor(context,{...services,inheritedSession:()=>({root,session:parentSession.id,rootCommand:parentSession.rootCommand,parentInstance:'patch-delivery'})},
                {name:'check'},[],{directory,all:true,...(forceWorker?{worker:true}:{local:true})},onSession,failureContext);
        },
        deliveryHistory:async(root,options,project)=>{
            const query=reportOutcome(compileSessionQuery(options.last===undefined?options:{...options,all:false}),services.error);
            const records=await readDeliverySessions(root,project);
            const numbers=new Map(taskPatches(records,parseManifest,project).map(p=>[p.session,p.number]));
            const rows=selectSessionHistory(records,r=>{
                const d=r.liveDelivery??(isDocumentObject(r.completionMetadata)?r.completionMetadata.delivery:undefined);
                return isDocumentObject(d)&&typeof d.filename==='string'&&(!options.failed||r.succeeded===false);
            },query.count).map(r=>{
                const d=r.liveDelivery??(r.completionMetadata as {delivery:Record<string,unknown>}).delivery;
                const manifest=isDocumentObject(d.manifest)?d.manifest:undefined,thread=isDocumentObject(manifest?.thread)?manifest.thread:undefined;
                return {session:r.session,number:numbers.get(r.session)??null,filename:d.filename as string,revision:typeof d.revision==='string'?d.revision:null,
                    patchCheck:typeof d.patchCheck==='boolean'?d.patchCheck:null,check:typeof d.check==='boolean'?d.check:null,
                    headMoved:d.headMoved===true,task:typeof thread?.title==='string'?thread.title:null,thread:typeof thread?.id==='string'?thread.id:null,
                    ...(Array.isArray(manifest?.resolves)&&manifest.resolves.length?{resolves:manifest.resolves}:{}),
                    batch:readVerificationBatch(d.batch),phase:r.liveDelivery&&typeof d.phase==='string'?d.phase:null,worker:typeof d.worker==='string'?d.worker:null};
            });
            const yesNo=(v:boolean|null)=>v===null?'—':v?'yes':'no';
            if(options.json)return JSON.stringify({root,rows},null,2)+'\n';
            const withResolutions=rows.some(r=>r.resolves?.length);
            return rows.length?historyTable([['#','PATCH FILE','TASK','GIT COMMIT','PATCH CHECK','LAOBAN CHECK','SESSION',...(withResolutions?['RESOLVES']:[])],...rows.map(r=>[
                String(r.number??'—'),r.filename,r.task??r.thread??'—',r.revision?.slice(0,12)??'—',yesNo(r.patchCheck),(r.phase??yesNo(r.check))+(r.batch?' ('+batchLabel(r.batch,r.session)+')':'')+(r.headMoved?' (HEAD moved)':'')+(r.phase&&r.worker?' ('+r.worker+')':''),r.session,...(withResolutions?[r.resolves?.filter(isDocumentObject).map(x=>'#'+String(x.number)).join(', ')||'—']:[])
            ])]):'No recorded deliveries\n';
        }
    };
}
