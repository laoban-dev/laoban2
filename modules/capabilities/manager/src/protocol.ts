import type {ServiceStatus} from '@laoban/service';

export const validName=(value:unknown):value is string=>typeof value==='string'&&/^[a-z0-9][a-z0-9-]{0,39}$/.test(value);
export const validVersion=(value:unknown):value is string=>typeof value==='string'&&/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/.test(value);
export const validRequestId=(value:unknown):value is string=>typeof value==='string'&&/^[0-9a-f-]{36}$/.test(value);
export type ManagerAction='start'|'stop'|'restart'|'update'|'diagnostics';
export interface ManagerRequest {readonly id:string;readonly worker:string;readonly action:ManagerAction;readonly version?:string;readonly issuedAt:number;readonly signature:string}
export interface ManagerResult {readonly id:string;readonly worker:string;readonly status:'succeeded'|'failed'|'expired'|'unknown';readonly message:string}
export interface ManagerAdmission {readonly id:string;readonly worker:string;readonly acceptedAt:number}
export const managementOfferMs=60*60_000;
export const requestExpired=(request:ManagerRequest,now:number)=>now>=request.issuedAt+managementOfferMs;
export interface ManagerHeartbeat {readonly name:string;readonly timestamp:number;readonly managerVersion:string;readonly activeRequest?:string;readonly lastError?:string}
export interface MachineMetrics {readonly timestamp:number;readonly logicalCores:number;readonly cpuPercent:number;readonly totalMemory:number;readonly freeMemory:number;readonly freeDisk:number;readonly workerStatus:ServiceStatus;readonly version:string;readonly desiredRunning:boolean;readonly restarts:number;readonly pendingUpdate?:{readonly previous:string;readonly target:string};readonly lastError?:string}
export interface ManagerView {readonly heartbeat:ManagerHeartbeat;readonly metrics?:MachineMetrics}
export interface ManagerStore {
    publish(heartbeat:ManagerHeartbeat):Promise<void>;
    publishMetrics(name:string,metrics:MachineMetrics):Promise<void>;
    managers():Promise<readonly ManagerView[]>;
    admission(name:string,id:string):Promise<ManagerAdmission|undefined>;
    admit(admission:ManagerAdmission):Promise<void>;
    submit(request:ManagerRequest):Promise<void>;
    requests(name:string):Promise<readonly ManagerRequest[]>;
    result(name:string,id:string):Promise<ManagerResult|undefined>;
    finish(result:ManagerResult):Promise<void>;
}
const validAction=(r:Partial<ManagerRequest>)=>['start','stop','restart','update','diagnostics'].includes(r.action??'')&&
    (r.action==='update'?validVersion(r.version):r.version===undefined);
const validSignature=(value:unknown):value is string=>typeof value==='string'&&/^[A-Za-z0-9+/]{86}==$/.test(value);
export function parseRequest(raw:unknown):ManagerRequest {
    const r=raw as Partial<ManagerRequest>|null;
    if(!r||!validRequestId(r.id)||!validName(r.worker)||!validAction(r)||!Number.isSafeInteger(r.issuedAt)||!validSignature(r.signature))throw Error('Invalid management request');
    return {id:r.id,worker:r.worker,action:r.action!,...(r.version===undefined?{}:{version:r.version}),issuedAt:r.issuedAt!,signature:r.signature};
}
export const freshManager=(h:ManagerHeartbeat,now:number,expiryMs=30_000)=>h.timestamp<=now+expiryMs&&h.timestamp>now-expiryMs;
export async function rollingRequests(store:ManagerStore,requests:readonly (ManagerRequest|(()=>Promise<ManagerRequest>))[],now:()=>number,sleep:(ms:number)=>Promise<void>,timeoutMs:number,onResult:(result:ManagerResult)=>void):Promise<void>{
    for(const offer of requests){
        const request=typeof offer==='function'?await offer():offer;
        const view=(await store.managers()).find(v=>v.heartbeat.name===request.worker);
        if(!view||!freshManager(view.heartbeat,now()))throw Error('Manager unavailable: '+request.worker);
        await store.submit(request);
        const end=Math.min(now()+timeoutMs,request.issuedAt+managementOfferMs);
        for(;;){
            const result=await store.result(request.worker,request.id);
            if(result){onResult(result);if(result.status!=='succeeded')throw Error(result.message);break;}
            if(now()>=end){
                const accepted=await store.admission(request.worker,request.id);
                throw Error('Management request outcome unknown: '+request.id+(accepted?' (accepted)':' (admission not observed)')+'; no automatic retry');
            }
            await sleep(500);
        }
    }
}
