import type {CliTypeclass} from '@laoban/cli-transport';
import {registerCommand} from '@laoban/cli-transport';
import {nativePoolOptions,setupPoolSmb,previewPoolSmb,poolSmbStatus,removePoolSmb} from '@laoban/node-manager';

/** The default Laoban SMB share set has a separate lifecycle. Pool init
 * composes the same provisioning operation; no service or key work here. */
export function registerSmbCommands<C>(cli:CliTypeclass<C>,admin:C,output:(text:string)=>void):void{
    const smb=cli.command(admin,'smb');cli.description(smb,'Manage the local Laoban SMB shares and firewall');
    registerCommand(cli,smb,{name:'setup',description:'Create owned filesystem shares and private-network firewall rule',
        options:[{flags:'--dry-run',description:'Show planned changes and elevation status without changing Windows'}],
        action:async(_args:[],o:{dryRun?:boolean})=>{
            const options={...nativePoolOptions(),report:(message:string)=>output(message+'\n')};
            if(o.dryRun){await previewPoolSmb(options);return;}
            const p=await setupPoolSmb(options);
            output('SMB shares ready: '+p.communication.unc+' and '+p.management.unc+'\n');
            output('Windows share and folder access is administered separately; worker setup checks actual service access.\n');
        }});
    registerCommand(cli,smb,{name:'status',description:'Inspect owned shares and private-network firewall rule',
        action:async()=>{output(JSON.stringify(await poolSmbStatus(nativePoolOptions()),null,2)+'\n');}});
    registerCommand(cli,smb,{name:'remove',description:'Remove owned shares and firewall rule; retain data and trust',
        options:[{flags:'--confirm',description:'Confirm no clients are using the shares'}],
        action:async(_args:[],o:{confirm?:boolean})=>{
            if(!o.confirm)throw Error('Stop clients using the shares first; use --confirm to remove SMB access');
            await removePoolSmb({...nativePoolOptions(),report:message=>output(message+'\n')});output('SMB access removed; local data and keys retained.\n');
        }});
}
