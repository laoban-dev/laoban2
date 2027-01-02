import {randomUUID} from 'node:crypto';
import {readFile,writeFile,rename,rm,copyFile,lstat,readdir} from 'node:fs/promises';
import {constants} from 'node:fs';
import {join} from 'node:path';
import {userInfo} from 'node:os';
import type {Machine} from './config';
import {readJson,writeJson} from './files';

const message=(e:unknown)=>e instanceof Error?e.message:String(e);
export async function probeWorkerDirectory(directory:string):Promise<void>{
    const file=join(directory,'.laoban-probe-'+randomUUID()),next=file+'.renamed';
    let stage='create',owned:string|undefined;
    try{
        await writeFile(file,'probe',{flag:'wx'});owned=file;
        stage='rename';await rename(file,next);owned=next;
        stage='read';if(await readFile(next,'utf8')!=='probe')throw Error('Readback mismatch');
        stage='delete';await rm(next);owned=undefined;
    }catch(e){
        throw Error(stage+' probe in '+directory+': '+message(e));
    }finally{
        if(owned)await rm(owned,{force:true}).catch(()=>{});
    }
}
export const accessStatusFile=(m:Machine,manager:boolean)=>manager?join(m.root,'manager-access.json'):join(m.root,'worker-run','worker-access.json');
interface AccessStatus {role:string;identity:string;ok:boolean;message:string}
export const readAccessStatus=(m:Machine,manager:boolean)=>readJson<AccessStatus>(accessStatusFile(m,manager));

async function copyTrust(source:string,target:string):Promise<void>{
    if(!(await lstat(source)).isFile())throw Error('Expected an ordinary management trust file: '+source);
    try{await copyFile(source,target,constants.COPYFILE_EXCL);}
    catch(e){if((e as NodeJS.ErrnoException).code!=='EEXIST')throw e;}
    if(!(await lstat(target)).isFile()||!(await readFile(source)).equals(await readFile(target)))throw Error('Management trust differs: '+source+'; inspect the host and local keys');
}
async function verifyManagementIsolation(m:Machine):Promise<void>{
    const readable=await readdir(m.management).then(()=>true,e=>{
        if(['EACCES','EPERM','ENOENT'].includes((e as NodeJS.ErrnoException).code??''))return false;
        throw e;
    });
    if(readable)throw Error('Worker can read the management share '+m.management+'; restrict it to trusted managers in Windows');
}
async function verifyShares(m:Machine,manager:boolean,verify:typeof probeWorkerDirectory):Promise<void>{
    await verify(m.communication);
    if(manager){
        await verify(m.poolAccess==='windows'?join(m.management,'managers'):m.management);
        if(m.poolAccess==='windows'){
            await copyTrust(join(m.management,'trust','control-public.pem'),m.managementPublicKey);
            await copyTrust(join(m.management,'trust','evidence-private.pem'),m.evidencePrivateKey);
        }
    }else if(m.poolAccess==='windows')await verifyManagementIsolation(m);
}

/** Run in the service's own OS logon context. No credentials or mappings are
 * managed by Laoban. Persist actual access results for setup and diagnostics. */
export async function connectMachineShares(m:Machine,manager:boolean,verify=probeWorkerDirectory):Promise<void>{
    const role=manager?'manager':'worker',identity=userInfo().username;
    const status=accessStatusFile(m,manager);
    const record=(ok:boolean,message:string)=>writeJson(status,{role,identity,ok,message},rename);
    try{
        await verifyShares(m,manager,verify);
        await record(true,'Share access verified');
    }catch(e){
        const detail=role+' service ('+identity+') filesystem check failed: '+message(e)+
            '. Check Windows network access, share and folder permissions for the service logon identity (Services > Log On), not the interactive user. For standalone PCs authorise an access name with laoban admin worker access add on the development PC, then rerun laoban admin worker setup --access <name> on this PC.';
        await record(false,detail).catch(()=>{});
        throw Error(detail);
    }
}
