import type {CliTypeclass} from '@laoban/cli-transport';
import {registerCommand} from '@laoban/cli-transport';
import {administerHostAccess,nativePoolOptions} from '@laoban/node-manager';

export function registerWorkerAccess<C>(cli:CliTypeclass<C>,worker:C,output:(text:string)=>void):void{
    const access=cli.command(worker,'access');
    cli.description(access,'Explicit Windows workgroup permissions on the development PC');
    const options=()=>({...nativePoolOptions(),report:(message:string)=>output(message+'\n')});
    registerCommand(cli,access,{name:'setup',description:'Create or repair host pool and Windows role permissions',
        action:async()=>administerHostAccess('setup',undefined,options())});
    registerCommand(cli,access,{name:'status',description:'Inspect Windows role memberships, SMB and folder permissions',
        action:async()=>administerHostAccess('status',undefined,options())});
    registerCommand(cli,access,{name:'add',description:'Authorise a worker access name using two Windows accounts; prompts for passwords',
        arguments:[{syntax:'<name>'}],action:async(args:[string])=>administerHostAccess('add',args[0],options())});
    registerCommand(cli,access,{name:'remove',description:'Disable access for one worker (stop it first; preserve data and accounts)',
        arguments:[{syntax:'<name>'}],options:[{flags:'--confirm',description:'Confirm revocation'}],
        action:async(args:[string],o:{confirm?:boolean})=>{
            if(!o.confirm)throw Error('Stop the worker first; specify --confirm to revoke access');
            await administerHostAccess('remove',args[0],options());
        }});
}
