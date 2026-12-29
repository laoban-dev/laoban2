import type {EvidenceCodec} from './signing';
import type {RenameFile} from '@laoban/filesystem';
import {mkdir,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {parseRequest,validName,validRequestId} from '@laoban/manager';
import type {ManagerStore,ManagerAdmission,ManagerRequest,ManagerResult,ManagerHeartbeat,MachineMetrics,ManagerView,RequestJournal} from '@laoban/manager';
import {dirs,readJson,writeJson,writeLocalOnce} from './files';

function name(value:string):string{if(!validName(value))throw Error('Invalid manager name');return value;}
function validMetrics(metrics:MachineMetrics):boolean{
    return [metrics.timestamp,metrics.logicalCores,metrics.cpuPercent,metrics.totalMemory,metrics.freeMemory,metrics.freeDisk,metrics.restarts].every(Number.isFinite)&&
        typeof metrics.version==='string'&&typeof metrics.desiredRunning==='boolean'&&
        ['absent','stopped','starting','running','stopping'].includes(metrics.workerStatus);
}
function id(value:string):string{if(!validRequestId(value))throw Error('Invalid management request ID');return value;}
export function filesystemManagerStore(root:string,rename:RenameFile,codec?:EvidenceCodec,report:(issue:string)=>void=()=>{}):ManagerStore{
    const base=(worker:string)=>join(root,'managers',name(worker));
    const requestDir=(worker:string,request:string)=>join(base(worker),'requests',id(request));
    async function readEvidence<T>(path:string,context:string):Promise<T|undefined>{
        const raw=await readJson<unknown>(path);
        return raw===undefined?undefined:codec?codec.decode<T>(context,raw):raw as T;
    }
    const writeEvidence=<T>(path:string,context:string,value:T)=>writeJson(path,codec?codec.encode(context,value):value,rename);
    async function result(worker:string,request:string):Promise<ManagerResult|undefined>{
        const r=await readEvidence<ManagerResult>(join(requestDir(worker,request),'result.json'),worker+'/result/'+request);
        if(r&&(r.id!==request||r.worker!==worker||!['succeeded','failed','expired','unknown'].includes(r.status)||typeof r.message!=='string'))throw Error('Invalid management result');
        return r;
    }
    const problem=(scope:string,e:unknown)=>report(scope+': '+(e instanceof Error?e.message:String(e)));
    async function admission(worker:string,request:string):Promise<ManagerAdmission|undefined>{
        const a=await readEvidence<ManagerAdmission>(join(requestDir(worker,request),'acceptance.json'),worker+'/admission/'+request);
        if(a&&(a.id!==request||a.worker!==worker||!Number.isFinite(a.acceptedAt)))throw Error('Invalid management admission');
        return a;
    }
    async function view(worker:string):Promise<ManagerView|undefined>{
        try{
            const heartbeat=await readEvidence<ManagerHeartbeat>(join(base(worker),'heartbeat.json'),worker+'/heartbeat');
            if(!heartbeat||heartbeat.name!==worker||!Number.isFinite(heartbeat.timestamp)||typeof heartbeat.managerVersion!=='string')
                throw Error('Missing or invalid manager heartbeat');
            try{
                const metrics=await readEvidence<MachineMetrics>(join(base(worker),'metrics.json'),worker+'/metrics');
                if(metrics&&!validMetrics(metrics))throw Error('Invalid machine metrics');
                return {heartbeat,...(metrics?{metrics}:{})};
            }catch(e){problem(worker+' metrics',e);return {heartbeat};}
        }catch(e){problem(worker+' heartbeat',e);return undefined;}
    }
    return {
        publish:h=>writeEvidence(join(base(h.name),'heartbeat.json'),h.name+'/heartbeat',h),
        publishMetrics:(worker,metrics)=>writeEvidence(join(base(worker),'metrics.json'),worker+'/metrics',metrics),
        managers:async()=>{
            const list:ManagerView[]=[];
            for(const worker of (await dirs(join(root,'managers'))).filter(validName)){
                const current=await view(worker);
                if(current)list.push(current);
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
                try{
                    const raw=await readJson<unknown>(join(requestDir(worker,request),'request.json'));
                    if(raw===undefined||await result(worker,request))continue;
                    const parsed=parseRequest(raw);
                    if(parsed.id!==request||parsed.worker!==worker)throw Error('Management request identity mismatch');
                    requests.push(parsed);
                }catch(e){problem(worker+' request '+request,e);}
            }
            return requests;
        },
        admission,
        admit:async a=>{
            const previous=await admission(a.worker,a.id);
            if(previous){if(JSON.stringify(previous)!==JSON.stringify(a))throw Error('Conflicting management admission');return;}
            await writeEvidence(join(requestDir(a.worker,a.id),'acceptance.json'),a.worker+'/admission/'+a.id,a);
        },
        result,
        finish:async r=>{
            const previous=await result(r.worker,r.id);
            if(previous){if(JSON.stringify(previous)!==JSON.stringify(r))throw Error('Conflicting management result');return;}
            await writeEvidence(join(requestDir(r.worker,r.id),'result.json'),r.worker+'/result/'+r.id,r);
        }
    };
}
export function localRequestJournal(root:string,_rename:RenameFile):RequestJournal{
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
        finish:r=>writeLocalOnce(join(path(r.id),'result.json'),r)
    };
}
