import type {EvidenceCodec} from './signing';
import type {RenameFile} from '@laoban/filesystem';
import {mkdir,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {parseRequest,validName,validRequestId} from '@laoban/manager';
import type {ManagerStore,ManagerRequest,ManagerResult,ManagerHeartbeat,MachineMetrics,ManagerView,RequestJournal} from '@laoban/manager';
import {dirs,readJson,writeJson} from './files';

function name(value:string):string{if(!validName(value))throw Error('Invalid manager name');return value;}
function id(value:string):string{if(!validRequestId(value))throw Error('Invalid management request ID');return value;}
export function filesystemManagerStore(root:string,rename:RenameFile,codec?:EvidenceCodec):ManagerStore{
    const base=(worker:string)=>join(root,'managers',name(worker));
    const requestDir=(worker:string,request:string)=>join(base(worker),'requests',id(request));
    async function readEvidence<T>(path:string,context:string):Promise<T|undefined>{
        const raw=await readJson<unknown>(path);
        return raw===undefined?undefined:codec?codec.decode<T>(context,raw):raw as T;
    }
    const writeEvidence=<T>(path:string,context:string,value:T)=>writeJson(path,codec?codec.encode(context,value):value,rename);
    async function result(worker:string,request:string):Promise<ManagerResult|undefined>{
        const r=await readEvidence<ManagerResult>(join(requestDir(worker,request),'result.json'),worker+'/result/'+request);
        if(r&&(r.id!==request||r.worker!==worker||!['succeeded','failed'].includes(r.status)||typeof r.message!=='string'))throw Error('Invalid management result');
        return r;
    }
    return {
        publish:h=>writeEvidence(join(base(h.name),'heartbeat.json'),h.name+'/heartbeat',h),
        publishMetrics:(worker,metrics)=>writeEvidence(join(base(worker),'metrics.json'),worker+'/metrics',metrics),
        managers:async()=>{
            const list:ManagerView[]=[];
            for(const worker of (await dirs(join(root,'managers'))).filter(validName)){
                const heartbeat=await readEvidence<ManagerHeartbeat>(join(base(worker),'heartbeat.json'),worker+'/heartbeat');
                if(!heartbeat||heartbeat.name!==worker||!Number.isFinite(heartbeat.timestamp)||typeof heartbeat.managerVersion!=='string')continue;
                const metrics=await readEvidence<MachineMetrics>(join(base(worker),'metrics.json'),worker+'/metrics');
                list.push({heartbeat,...(metrics?{metrics}:{})});
            }
            return list;
        },
        submit:async raw=>{
            const r=parseRequest(raw),dir=requestDir(r.worker,r.id);
            await mkdir(join(base(r.worker),'requests'),{recursive:true});
            await mkdir(dir); // reservation: duplicate identifiers cannot replace an offer
            await writeJson(join(dir,'request.json'),r,rename);
        },
        requests:async(worker)=>{
            const requests:ManagerRequest[]=[];
            for(const request of (await dirs(join(base(worker),'requests'))).filter(validRequestId)){
                const raw=await readJson<unknown>(join(requestDir(worker,request),'request.json'));
                if(raw===undefined||await result(worker,request))continue;
                try{
                    const parsed=parseRequest(raw);
                    if(parsed.id===request&&parsed.worker===worker)requests.push(parsed);
                }catch{/* Invalid management input is never executed. */}
            }
            return requests;
        },
        result,
        finish:async r=>{
            const previous=await result(r.worker,r.id);
            if(previous){if(JSON.stringify(previous)!==JSON.stringify(r))throw Error('Conflicting management result');return;}
            await writeEvidence(join(requestDir(r.worker,r.id),'result.json'),r.worker+'/result/'+r.id,r);
        }
    };
}
export function localRequestJournal(root:string,rename:RenameFile):RequestJournal{
    const path=(request:string)=>join(root,id(request));
    return {
        claim:async request=>{
            await mkdir(root,{recursive:true});
            try{await mkdir(path(request.id));}
            catch(e){if((e as NodeJS.ErrnoException).code==='EEXIST')return false;throw e;}
            await writeFile(join(path(request.id),'request.json'),JSON.stringify(request)+'\n',{flag:'wx'});
            return true;
        },
        result:request=>readJson(join(path(request),'result.json')),
        finish:r=>writeJson(join(path(r.id),'result.json'),r,rename)
    };
}
