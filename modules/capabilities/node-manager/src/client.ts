import type {RenameFile} from '@laoban/filesystem';
import {randomUUID} from 'node:crypto';
import {setTimeout as sleep} from 'node:timers/promises';
import {freshManager,rollingRequests} from '@laoban/manager';
import type {ManagerAction,ManagerResult} from '@laoban/manager';
import {filesystemManagerStore} from './store';
import {signManagementRequest,evidenceCodec} from './signing';
export async function requestManagers(directory:string,action:ManagerAction,name:string|undefined,all:boolean,version:string|undefined,keyPath:string,evidenceKey:string,rename:RenameFile,report:(result:ManagerResult)=>void):Promise<void>{
    if(all===!!name)throw Error('Choose one manager name or --all');
    const store=filesystemManagerStore(directory,rename,await evidenceCodec(evidenceKey));
    const views=await store.managers();
    const names=all?views.map(v=>v.heartbeat.name).sort():[name!];
    if(!names.length)throw Error('No registered managers');
    // Preflight the entire selected fleet before starting a rolling operation.
    for(const worker of names)if(!views.some(v=>v.heartbeat.name===worker&&freshManager(v.heartbeat,Date.now())))throw Error('Manager unavailable: '+worker);
    const requests=await Promise.all(names.map(worker=>signManagementRequest({id:randomUUID(),worker,action,issuedAt:Date.now(),...(version===undefined?{}:{version})},keyPath)));
    await rollingRequests(store,requests,Date.now,ms=>sleep(ms),60*60_000,report);
}
