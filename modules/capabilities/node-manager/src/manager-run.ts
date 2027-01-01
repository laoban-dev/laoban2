import type {ManagerAccess} from './access';
import {availableParallelism,cpus,totalmem,freemem} from 'node:os';
import {statfs,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {setTimeout as sleep} from 'node:timers/promises';
import {handleRequest} from '@laoban/manager';
import type {MachineMetrics,ManagerHeartbeat,ManagerStore} from '@laoban/manager';
import type {Machine} from './config';
import {readState,localManagementDirectory} from './config';
import {workerLifecycle} from './machine';
import {filesystemManagerStore,localRequestJournal} from './store';
import {verifyManagementRequest,evidenceCodec} from './signing';
import {readJson,writeJson} from './files';
const message=(e:unknown)=>e instanceof Error?e.message:String(e);
const runFile=(m:Machine)=>join(m.root,'manager-run.json');
const stopFile=(m:Machine)=>join(m.root,'manager-stop.json');
interface Run {id:string;pid:number}
function cpuTimes(){
    return cpus().reduce((a,c)=>({idle:a.idle+c.times.idle,total:a.total+Object.values(c.times).reduce((x,y)=>x+y,0)}),{idle:0,total:0});
}
export async function requestManagerStop(m:Machine,access:ManagerAccess):Promise<void>{
    const deadline=Date.now()+30_000;
    for(;;){
        const run=await readJson<Run>(runFile(m));
        if(run){
            try{process.kill(run.pid,0);await writeJson(stopFile(m),{id:run.id},access.rename);return;}
            catch(e){if((e as NodeJS.ErrnoException).code!=='ESRCH')throw e;}
        }
        if(Date.now()>=deadline)throw Error('Manager has not published its run identity');
        await sleep(250);
    }
}
/** Telemetry is independent of the serial management loop. Failed share writes
 * are retried on the next tick and cannot block local recovery. */
export async function runManager(m:Machine,access:ManagerAccess,report:(message:string)=>void):Promise<void>{
    const release=await access.acquireOwnership(join(m.root,'manager-ownership'),m.name);
    try{await runOwnedManager(m,access,report);}finally{await release();}
}
async function runOwnedManager(m:Machine,access:ManagerAccess,report:(message:string)=>void):Promise<void>{
    const store=filesystemManagerStore(m.management,access.rename,await evidenceCodec(m.evidencePrivateKey,true),report),journal=localRequestJournal(join(m.root,'receipts'),access.rename);
    const local=m.poolAccess==='windows'?filesystemManagerStore(localManagementDirectory(m),access.rename,
        await evidenceCodec(join(m.root,'manager-private','local-evidence-private.pem'),true),report):undefined;
    const channels=local?[{store,key:m.managementPublicKey},{store:local,key:join(m.root,'manager-private','local-control-public.pem')}]:[{store,key:m.managementPublicKey}];
    const worker=workerLifecycle(m,access),run={id:randomUUID(),pid:process.pid};
    await writeJson(runFile(m),run,access.rename);
    let active:string|undefined,lastError:string|undefined,restarts=0,done=false,nextMonitor=0,previousCpu=cpuTimes();
    const fail=(e:unknown)=>{lastError=message(e);report(lastError);};
    const heartbeat=async()=>{
        const h:ManagerHeartbeat={name:m.name,timestamp:Date.now(),managerVersion:m.managerVersion,
            ...(active?{activeRequest:active}:{}),...(lastError?{lastError}:{})};
        await Promise.all(channels.map(async c=>c.store.publish(h)));
        if(local)await writeJson(join(m.root,'manager-ready.json'),{id:run.id,timestamp:h.timestamp},access.rename);
    };
    const metrics=async()=>{
        const now=cpuTimes(),delta=now.total-previousCpu.total;
        const cpuPercent=delta>0?Math.max(0,Math.min(100,100*(1-(now.idle-previousCpu.idle)/delta))):0;
        previousCpu=now;
        const disk=await statfs(m.root),state=await readState(m);
        const snapshot:MachineMetrics={timestamp:Date.now(),logicalCores:availableParallelism(),cpuPercent,totalMemory:totalmem(),freeMemory:freemem(),
            freeDisk:disk.bavail*disk.bsize,workerStatus:await worker.status(),version:state.version,desiredRunning:state.desiredRunning,restarts,...(state.pending?{pendingUpdate:{previous:state.pending.previous,target:state.pending.target}}:{}),...(lastError?{lastError}:{})};
        await Promise.all(channels.map(c=>c.store.publishMetrics(m.name,snapshot)));
    };
    function background(task:()=>Promise<void>,interval:number){
        let pending:Promise<void>|undefined;
        const tick=()=>{if(!pending&&!done)pending=task().catch(fail).finally(()=>{pending=undefined;});};
        tick();const timer=setInterval(tick,interval);
        return async()=>{clearInterval(timer);await pending;};
    }
    const stopHeartbeat=background(heartbeat,2000),stopMetrics=background(metrics,60_000);
    const stopRequested=async()=>done||(await readJson<{id:string}>(stopFile(m)))?.id===run.id;
    async function processRequests(recoveryBlocked:boolean,store:ManagerStore,key:string){
        try{
            for(const request of await store.requests(m.name)){
                if(await stopRequested())break;
                try{await verifyManagementRequest(request,key,Date.now(),true);}
                catch(e){fail(e);continue;}
                active=request.id;
                try{
                    const result=await handleRequest(store,journal,request,async r=>{
                        if(recoveryBlocked&&r.action!=='diagnostics')throw Error('Worker recovery is pending; inspect diagnostics');
                        return worker.execute(r);
                    },Date.now);
                    if(result.status!=='succeeded')fail(result.message);else lastError=undefined;
                }catch(e){fail(e);}finally{active=undefined;}
            }
        }catch(e){fail(e);}
    }
    const onSignal=()=>{done=true;};process.on('SIGINT',onSignal);process.on('SIGTERM',onSignal);
    try{
        while(!await stopRequested()){
            let recoveryBlocked=false;
            try{
                // Roll back any durable unfinished version switch before new requests.
                await worker.recover();
                if(Date.now()>=nextMonitor){
                    nextMonitor=Date.now()+60_000;
                    if(await worker.monitor())restarts++;
                }
            }catch(e){fail(e);recoveryBlocked=true;}
            for(const c of channels)await processRequests(recoveryBlocked,c.store,c.key);
            await sleep(1000);
        }
    }finally{
        done=true;await Promise.all([stopHeartbeat(),stopMetrics()]);
        process.off('SIGINT',onSignal);process.off('SIGTERM',onSignal);
        if((await readJson<Run>(runFile(m)))?.id===run.id)await rm(runFile(m),{force:true});
    }
}
