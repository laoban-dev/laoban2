import type {ProjectHealthQuery} from './health-inspection';
import type {ReleaseInspectionQueries} from './release-inspection';
import type {DeliveryInspectionQuery} from './delivery-inspection';
import {spawn} from 'node:child_process';
import type {Server} from 'node:http';
import type {AssetLease,GitObservation} from './assets';
import type {SessionInspectionQueries} from '@laoban/session';
import type {WorkerInspectionQueries} from '@laoban/worker';
import type {ProjectOverviewQuery} from '@laoban/module-discovery';
import {listenWorkbench} from './http';
import {workbenchAssets} from './asset-provider';

export interface WorkbenchRequest {
    readonly port:number;
    readonly open:boolean;
    readonly overview:ProjectOverviewQuery;
    readonly workers:WorkerInspectionQueries;
    readonly sessions:SessionInspectionQueries;
    readonly health:ProjectHealthQuery;
    readonly releases:ReleaseInspectionQueries;
    readonly deliveries:DeliveryInspectionQuery;
    readonly git:GitObservation;
    readonly output:(message:string)=>void;
    readonly error:(message:string)=>void;
}

export function openWorkbenchBrowser(url:string):Promise<void>{
    const [command,...args]=process.platform==='win32'?['rundll32.exe','url.dll,FileProtocolHandler',url]:
        process.platform==='darwin'?['open',url]:['xdg-open',url];
    return new Promise((resolve,reject)=>{
        const child=spawn(command!,args,{stdio:'ignore',windowsHide:true});
        child.once('error',reject);
        child.once('spawn',()=>{child.unref();resolve();});
    });
}
function untilClosed(server:Server):Promise<void>{
    return new Promise((resolve,reject)=>{
        const stop=()=>server.close();
        const cleanup=()=>{process.off('SIGINT',stop);process.off('SIGTERM',stop);};
        process.once('SIGINT',stop);process.once('SIGTERM',stop);
        server.once('close',()=>{cleanup();resolve();});
        server.once('error',error=>{cleanup();reject(error);});
    });
}
async function runServer(request:WorkbenchRequest,assets:AssetLease):Promise<void>{
    const server=await listenWorkbench(assets.directory,request.overview,request.port,request.workers,request.sessions,request.deliveries,request.releases,request.health);
    const closed=untilClosed(server);
    const url='http://127.0.0.1:'+request.port;
    request.output('Laoban workbench: '+url+'\n');
    if(request.open)await openWorkbenchBrowser(url).catch(()=>request.error('Could not open browser; visit '+url+'\n'));
    await closed;
}
export async function serveWorkbench(request:WorkbenchRequest):Promise<void>{
    const assets=await workbenchAssets(request.git,message=>request.output(message+'\n'));
    try{await runServer(request,assets);}finally{await assets.release();}
}
