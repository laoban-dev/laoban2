import {lstat,writeFile,mkdir,rm,mkdtemp,rename,rmdir} from 'node:fs/promises';
import {join,dirname} from 'node:path';

const code=(e:unknown)=>(e as {code?:string}).code;
const missing=(e:unknown)=>code(e)==='ENOENT';
const delay=(ms:number)=>new Promise<void>(resolve=>setTimeout(resolve,ms));

export const withDeliveryLock=async<T>(lock:string,work:()=>Promise<T>):Promise<T>=>{
    const deadline=Date.now()+30000;
    for(;;){
        try{await mkdir(lock);break;}
        catch(e){
            if(code(e)!=='EEXIST')throw e;
            if(Date.now()>=deadline)throw Error('Patch transaction still locked (active or interrupted): '+lock+'; inspect Git state and confirm no transaction is running before removing a stale lock');
            await delay(50);
        }
    }
    try{return await work();}finally{await rmdir(lock);}
};

const revisionPattern='(?:[a-f0-9]{40}|[a-f0-9]{64})';
const validRevision=new RegExp('^'+revisionPattern+'$');
export const checkFile=(revision:string)=>{
    if(!validRevision.test(revision))throw Error('Invalid check revision');
    return 'checks/'+revision+'.json';
};
const stateDirectory=(root:string)=>join(root,'.laoban','state');
async function ordinaryDirectory(path:string,create=false):Promise<boolean>{
    if(create)await mkdir(path,{recursive:true});
    try{
        if(!(await lstat(path)).isDirectory())throw Error('Expected ordinary Laoban state directory: '+path);
        return true;
    }catch(e){if(missing(e)&&!create)return false;throw e;}
}
export async function stateRoot(root:string,create=false):Promise<string>{
    const marker=join(root,'.laoban'),state=stateDirectory(root);
    if(await ordinaryDirectory(marker,create)&&await ordinaryDirectory(state,create)&&create){
        // Existing projects need not change their tracked .gitignore on upgrade.
        try{await writeFile(join(state,'.gitignore'),'*\n',{flag:'wx'});}
        catch(e){if(code(e)!=='EEXIST')throw e;}
    }
    return state;
}
async function replaceBytes(path:string,bytes:Uint8Array):Promise<void>{
    const dir=await mkdtemp(join(dirname(path),'laoban-metadata-'));
    try{
        const temp=join(dir,'data.json');
        await writeFile(temp,bytes,{flag:'wx'});
        await rename(temp,path);
    }finally{await rm(dir,{recursive:true,force:true});}
}

/** Local state belongs exclusively to the worktree. */
export function deliveryState(ordinaryBytes:(path:string)=>Promise<Uint8Array>){
    async function optionalBytes(path:string):Promise<Uint8Array|undefined>{
        try{return await ordinaryBytes(path);}catch(e){if(missing(e))return undefined;throw e;}
    }
    async function path(root:string,name:string,create=false):Promise<string>{
        const target=join(await stateRoot(root,create),name);
        await ordinaryDirectory(dirname(target),create);
        return target;
    }
    return {
        read:async(root:string,name:string):Promise<unknown>=>{
            const bytes=await optionalBytes(await path(root,name));
            return bytes===undefined?undefined:JSON.parse(new TextDecoder().decode(bytes));
        },
        write:async(root:string,name:string,data:unknown)=>
            replaceBytes(await path(root,name,true),new TextEncoder().encode(JSON.stringify(data,null,2)+'\n')),
        clearReceipt:async(root:string)=>rm(await path(root,'delivery.json'),{force:true}),
        lock:async<T>(root:string,work:()=>Promise<T>):Promise<T>=>
            withDeliveryLock(await path(root,'delivery.lock',true),work)
    };
}
