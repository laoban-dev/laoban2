import type {ChildProcess} from 'node:child_process';
import {setTimeout as delay} from 'node:timers/promises';
import type {WorkerView} from '@laoban/worker';

// Loading the source CLI, native boot evidence and retained Git caches may
// take longer under a concurrent Windows release check than ordinary job waits.
export const workerStartupTimeout=60_000;
interface StartupClock {
    readonly now:()=>number;
    readonly wait:(ms:number)=>Promise<void>;
}
const clock:StartupClock={now:()=>performance.now(),wait:delay};

export async function waitForWorkerStartup(child:ChildProcess,workers:()=>Promise<readonly WorkerView[]>,
    matches:(view:WorkerView)=>boolean,label:string,time:StartupClock=clock):Promise<WorkerView>{
    let output='',errors='',spawnError:Error|undefined,observed:readonly WorkerView[]=[];
    child.stdout?.on('data',data=>output=(output+String(data)).slice(-2000));
    child.stderr?.on('data',data=>errors=(errors+String(data)).slice(-2000));
    child.on('error',error=>{spawnError=error;});
    const description=()=>label+'\nobserved workers: '+JSON.stringify(observed.map(w=>({
        name:w.registration.name,status:w.heartbeat.status,execution:!!w.heartbeat.execution})))+
        '\nstdout: '+(output||'(empty)')+'\nstderr: '+(errors||'(empty)');
    const end=time.now()+workerStartupTimeout;
    for(;;){
        if(spawnError)throw Error('Worker could not start: '+description(),{cause:spawnError});
        if(child.exitCode!==null||child.signalCode!==null)throw Error('Worker exited before readiness ('+(child.exitCode??child.signalCode)+'): '+description());
        observed=await workers();
        const view=observed.find(matches);
        if(view)return view;
        const remaining=end-time.now();
        if(remaining<=0)throw Error('Timed out after '+workerStartupTimeout+'ms waiting for '+description());
        await time.wait(Math.min(30,remaining));
    }
}
