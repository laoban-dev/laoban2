import type {CliTypeclass} from '@laoban/cli-transport';
import {registerCommand} from '@laoban/cli-transport';
import {nativePoolOptions,setupWorkerAccess,setupPoolSmb,previewPoolSmb,poolSmbStatus,removePoolSmb} from '@laoban/node-manager';

/** The default Laoban SMB share set has a separate lifecycle. Pool init
 * composes the same provisioning operation; no service or key work here. */
export function registerSmbCommands<C>(cli:CliTypeclass<C>,admin:C,output:(text:string)=>void):void{
    const smb=cli.command(admin,'smb');cli.description(smb,'Manage the local Laoban SMB shares and firewall');
    registerCommand(cli,smb,{name:'setup',description:'Create owned communication and management SMB shares without initializing worker trust',
        options:[{flags:'--dry-run',description:'Show planned changes and elevation status without changing Windows'}],
        action:async(_args:[],o:{dryRun?:boolean})=>{
            const options={...nativePoolOptions(),report:(message:string)=>output(message+'\n')};
            if(o.dryRun)return previewPoolSmb(options);
            const p=await setupPoolSmb(options);
            output('SMB shares ready: '+p.communication.unc+' and '+p.management.unc+'\nFor workgroup workers, run laoban admin smb access once.\n');
        }});
    registerCommand(cli,smb,{name:'access',description:'Create or reuse one restricted execution-share account for workgroup workers',
        action:async()=>{const access=await setupWorkerAccess({...nativePoolOptions(),report:message=>output(message+'\n')});
            output('Worker SMB user: '+access.user+'\nPassword is in protected local file: '+access.file+'\n');}});
    registerCommand(cli,smb,{name:'status',description:'Inspect owned shares and private-network firewall rule',
        action:async()=>{output(JSON.stringify(await poolSmbStatus(nativePoolOptions()),null,2)+'\n');}});
    registerCommand(cli,smb,{name:'remove',description:'Remove owned shares and firewall rule; retain accounts, data and trust',
        options:[{flags:'--confirm',description:'Confirm no clients are using the shares'}],
        action:async(_args:[],o:{confirm?:boolean})=>{
            if(!o.confirm)throw Error('Stop clients using the shares first; use --confirm to remove SMB access');
            await removePoolSmb({...nativePoolOptions(),report:message=>output(message+'\n')});output('SMB access removed; local data, accounts and keys retained.\n');
        }});
}
