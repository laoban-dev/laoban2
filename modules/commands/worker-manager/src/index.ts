#!/usr/bin/env node
import {runCommander,runNodeCli} from '@laoban/cli-commander';
import {registerCommand} from '@laoban/cli-transport';
import {windowsAdministrator,loadMachine,installMachine,startMachine,uninstallMachine,runManager,requestManagerStop,runWorkerRelease,requestWorkerStop,connectMachineShares,verifyMachine,generateManagementKeys,ensureMachineVersion} from '@laoban/node-manager';
import type {Machine} from '@laoban/node-manager';

import {nativePathOperations,readLocalDirectoryEntries,renameLocalFile} from '@laoban/filesystem-local';
import {localWorkerStore,acquireManagerOwnership} from '@laoban/node-worker';
import {createWinSwServiceManager} from '@laoban/node-service';
import type {ManagerAccess} from '@laoban/node-manager';
const nativeAccess:ManagerAccess={rename:renameLocalFile,acquireOwnership:acquireManagerOwnership,workerStore:root=>localWorkerStore(root,{paths:nativePathOperations,readDirectoryEntries:readLocalDirectoryEntries,rename:renameLocalFile}),serviceManager:createWinSwServiceManager};

runNodeCli(async(args,output)=>{
    const access:ManagerAccess={...nativeAccess,administrator:windowsAdministrator,report:message=>output.writeOut(message+'\n')};
    let code=0;
    const result=await runCommander({name:'laoban-worker-manager',description:'Independent Laoban machine manager'},(cli,root)=>{
        const config={flags:'--config <path>',description:'Machine configuration',settings:{required:true}};
        const actions:readonly [string,(m:Machine)=>Promise<void>][]=[
            ['run-manager',async m=>{await connectMachineShares(m,true);await runManager(m,access,text=>output.writeErr(text+'\n'));}],
            ['run-worker',async m=>{await connectMachineShares(m,false);code=await runWorkerRelease(m,access);}],
            ['request-manager-stop',m=>requestManagerStop(m,access)],['request-worker-stop',async m=>{await connectMachineShares(m,false);await requestWorkerStop(m,access);}],
            ['verify-machine',m=>verifyMachine(m,access)],['start-machine',m=>startMachine(m,access)],['uninstall-machine',m=>uninstallMachine(m,access)]];
        for(const [name,action] of actions)registerCommand(cli,root,{name,description:name.replace(/-/g,' '),options:[config],
            action:async(_args:[],o:{config:string})=>action(await loadMachine(o.config))});
        registerCommand(cli,root,{name:'keygen',description:'Generate local manager signing keys',
            options:[{flags:'--private-key <path>',description:'Private key output',settings:{required:true}},{flags:'--public-key <path>',description:'Public key output',settings:{required:true}}],
            action:async(_args:[],o:{privateKey:string;publicKey:string})=>generateManagementKeys(o.privateKey,o.publicKey)});
        registerCommand(cli,root,{name:'ensure-machine',description:'Start or upgrade through the local manager',
            options:[config,{flags:'--version <version>',description:'Exact selected Laoban version',settings:{required:true}}],
            action:async(_args:[],o:{config:string;version:string})=>ensureMachineVersion(await loadMachine(o.config),o.version,access,message=>output.writeOut(message+'\n'))});
        registerCommand(cli,root,{name:'install-machine' ,description:'Stage initial release and install both local services',
            options:[config,{flags:'--version <version>',description:'Exact initial Laoban version',settings:{required:true}}],
            action:async(_args:[],o:{config:string;version:string})=>installMachine(await loadMachine(o.config),o.version,access)});
    },args,output);
    return result||code;
});
