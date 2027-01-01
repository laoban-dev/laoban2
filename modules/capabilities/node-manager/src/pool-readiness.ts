import {setTimeout as sleep} from 'node:timers/promises';
import {join} from 'node:path';
import {valueOrThrow} from '@laoban/errors';
import type {Machine} from './config';
import {managerId,workerId,readState,runDirectory} from './config';
import {machineServices} from './machine';
import type {ManagerAccess} from './access';
import {readAccessStatus} from './service-network';
import {readJson} from './files';
/** The manager writes ready.json only after observing the matching worker
 * registration through its own authenticated execution-share connection. */
export async function verifyMachine(m:Machine,access:ManagerAccess,now=Date.now,wait:(ms:number)=>Promise<void>=sleep):Promise<void>{
    const services=machineServices(m,access),deadline=now()+180_000;
    while(now()<deadline){
        const manager=valueOrThrow(await services.manager.status(managerId(m)));
        const worker=valueOrThrow(await services.worker.status(workerId(m)));
        if(m.poolAccess==='windows'){
            for(const role of [true,false]){
                const status=await readAccessStatus(m,role);
                if(status&&!status.ok)throw Error(status.message);
            }
        }
        const managerRun=await readJson<{id:string}>(join(m.root,'manager-run.json'));
        const managerReady=await readJson<{id:string;timestamp:number}>(join(m.root,'manager-ready.json'));
        const managerVerified=m.poolAccess!=='windows'||!!managerRun&&managerReady?.id===managerRun.id&&now()-managerReady.timestamp<15_000;
        const state=await readState(m);
        const run=await readJson<{id:string;version:string}>(join(runDirectory(m),'launch.json'));
        const ready=await readJson<{id:string}>(join(runDirectory(m),'ready.json'));
        if(manager==='running'&&managerVerified&&(!state.desiredRunning?worker==='stopped':
            worker==='running'&&!!run&&run.version===state.version&&ready?.id===run.id))return;
        await wait(1000);
    }
    throw Error('Manager/worker registration was not confirmed. Inspect local service logs and pool diagnostics before retrying.');
}
