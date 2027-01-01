import type {CliTypeclass} from '@laoban/cli-transport';
import type {PoolRole} from '@laoban/node-manager';
import {registerCommand} from '@laoban/cli-transport';
import {nativePoolOptions,configureManagedAccess,setupPoolRoles,grantPoolRole,createPoolRoleAccount,readPool,setupPoolSmb,previewPoolSmb,poolSmbStatus,removePoolSmb} from '@laoban/node-manager';

/** The default Laoban SMB share set has a separate lifecycle. Pool init
 * composes the same provisioning operation; no service or key work here. */
export function registerSmbCommands<C>(cli:CliTypeclass<C>,admin:C,output:(text:string)=>void):void{
    const smb=cli.command(admin,'smb');cli.description(smb,'Manage the local Laoban SMB shares and firewall');
    registerCommand(cli,smb,{name:'setup',description:'Create owned filesystem shares and private-network firewall rule',
        options:[{flags:'--dry-run',description:'Show planned changes and elevation status without changing Windows'}],
        action:async(_args:[],o:{dryRun?:boolean})=>{
            const options={...nativePoolOptions(),report:(message:string)=>output(message+'\n')};
            if(o.dryRun){await previewPoolSmb(options);output('Ensure Laoban Workers and Laoban Managers Windows groups and share/folder permissions\n');return;}
            const p=await setupPoolSmb(options);
            await setupPoolRoles(p);
            output('SMB shares ready: '+p.communication.unc+' and '+p.management.unc+'\n');
        }});
    registerCommand(cli,smb,{name:'grant',description:'Grant an existing Windows identity a pool role',arguments:[{syntax:'<principal>'}],
        options:[{flags:'--role <role>',description:'worker or manager',settings:{required:true}},{flags:'--create',description:'Create a restricted local Windows account with a native password prompt'}],
        action:async(args:[string],o:{role:PoolRole;create?:boolean})=>{
            const options=nativePoolOptions(),p=await readPool(options.root);
            if(!p)throw Error('Run laoban admin smb setup first');
            const principal=o.create?await createPoolRoleAccount(p,o.role,args[0]):args[0];
            await grantPoolRole(p,o.role,principal);output('Granted '+args[0]+' role '+o.role+'\n');
        }});
    registerCommand(cli,smb,{name:'connect',description:'Configure Windows SMB credentials for an installed service identity',
        arguments:[{syntax:'<role>'}],action:async(args:['worker'|'manager'])=>configureManagedAccess(args[0],output,output)});
    registerCommand(cli,smb,{name:'status',description:'Inspect owned shares and private-network firewall rule',
        action:async()=>{output(JSON.stringify(await poolSmbStatus(nativePoolOptions()),null,2)+'\n');}});
    registerCommand(cli,smb,{name:'remove',description:'Remove owned shares and firewall rule; retain accounts, data and trust',
        options:[{flags:'--confirm',description:'Confirm no clients are using the shares'}],
        action:async(_args:[],o:{confirm?:boolean})=>{
            if(!o.confirm)throw Error('Stop clients using the shares first; use --confirm to remove SMB access');
            await removePoolSmb({...nativePoolOptions(),report:message=>output(message+'\n')});output('SMB access removed; local data, accounts and keys retained.\n');
        }});
}
