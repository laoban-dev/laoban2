import {reportOutcome} from '@laoban/command-support';
import {isDocumentObject} from '@laoban/config-discovery';
import {value,makeErrorFromException} from '@laoban/errors';
import {compileSessionQuery,historyTable} from '@laoban/command-history';
import {invokeScript} from '@laoban/command-script';
import type {PatchServices} from './index';
import type {GitSnapshot} from '@laoban/module-discovery';
import {defaultSessionRecording,readSessionHistory,runSession,selectSessionHistory} from '@laoban/session';
import type {ScriptCommandServices} from '@laoban/command-script';

// Delivery bookkeeping is ordinary session evidence, not a second history store.
export function patchSessions(services:ScriptCommandServices):Pick<PatchServices,'recordDelivery'|'deliveryHistory'|'verifyPatch'|'readDeliverySessions'>{
    const snapshot=async(root:string):Promise<GitSnapshot>=>{
        try{return await services.gitSnapshot?.(root)??{kind:'unavailable',reason:'No Git snapshot source'};}
        catch{return {kind:'unavailable',reason:'Git snapshot unavailable'};}
    };
    const readDeliverySessions=async(root:string)=>{
        const files=services.configFiles,paths=files.paths;
        return reportOutcome(await readSessionHistory({paths,inspect:files.inspectEntry??files.inspect,
            readBytes:files.readBytes,list:directory=>services.cleanup.list(directory)},root),services.error);
    };
    return {
        readDeliverySessions,
        recordDelivery:async(root,action,result,work)=>{
            const store=services.sessionStores(services.configFiles.paths.join(root,'.laoban','sessions')).sessions;
            const git=await snapshot(root);
            let failure:unknown,failed=false;
            const session=reportOutcome(await runSession(store,defaultSessionRecording,
                {request:{name:'patch'},args:[action],metadata:{command:'patch',git}},undefined,
                async session=>{
                    try{await work({id:session.id,rootCommand:session.rootCommand??'patch-'+action});}
                    catch(e){failed=true;failure=e;}
                    return {commands:failed?makeErrorFromException('Patch '+action,failure):value({succeeded:true}),evidence:[]};
                },undefined,'patch-'+action,{completionMetadata:async()=>({git:await snapshot(root),delivery:result})}),services.error);
            reportOutcome(session.finalisation,services.error);
            if(failed)throw failure;
            if(!session.succeeded)throw Error('Delivery session evidence could not be recorded');
        },
        verifyPatch:async(context,directory,onSession,parentSession,failureContext)=>{
            const root=await services.configFiles.canonicalPath(directory);
            // Parent membership is invocation-local; no process-global state or alternate checkout.
            await invokeScript(context,{...services,inheritedSession:()=>({root,session:parentSession.id,rootCommand:parentSession.rootCommand,parentInstance:'patch-delivery'})},
                {name:'check'},[],{directory,all:true},onSession,failureContext);
        },
        deliveryHistory:async(root,options)=>{
            const query=reportOutcome(compileSessionQuery(options),services.error);
            const records=await readDeliverySessions(root);
            const rows=selectSessionHistory(records,r=>{
                const d=isDocumentObject(r.completionMetadata)?r.completionMetadata.delivery:undefined;
                return isDocumentObject(d)&&typeof d.filename==='string'&&(!options.failed||r.succeeded===false);
            },query.count).map(r=>{
                const d=(r.completionMetadata as {delivery:Record<string,unknown>}).delivery;
                return {session:r.session,filename:d.filename as string,revision:typeof d.revision==='string'?d.revision:null,
                    patchCheck:typeof d.patchCheck==='boolean'?d.patchCheck:null,check:typeof d.check==='boolean'?d.check:null,
                    headMoved:d.headMoved===true};
            });
            const yesNo=(v:boolean|null)=>v===null?'—':v?'yes':'no';
            if(options.json)return JSON.stringify({root,rows},null,2)+'\n';
            return rows.length?historyTable([['PATCH FILE','GIT COMMIT','PATCH CHECK','LAOBAN CHECK','SESSION'],...rows.map(r=>[
                r.filename,r.revision?.slice(0,12)??'—',yesNo(r.patchCheck),yesNo(r.check)+(r.headMoved?' (HEAD moved)':''),r.session
            ])]):'No recorded deliveries\n';
        }
    };
}
