import {lstat,readdir,writeFile,mkdir,rm,mkdtemp,rename,rmdir} from 'node:fs/promises';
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

const fixedNames:Readonly<Record<string,string>>={
    'laoban-delivery.json':'delivery.json',
    'laoban-patch-ids.json':'patch-ids.json',
    'laoban-threads.json':'threads.json'
};
const revisionPattern='(?:[a-f0-9]{40}|[a-f0-9]{64})';
const legacyCheck=new RegExp('^laoban-check-('+revisionPattern+')\\.json$');
const validRevision=new RegExp('^'+revisionPattern+'$');
export const checkFile=(revision:string)=>{
    if(!validRevision.test(revision))throw Error('Invalid check revision');
    return 'checks/'+revision+'.json';
};
function destination(name:string):string|undefined{
    if(Object.hasOwn(fixedNames,name))return fixedNames[name];
    const match=legacyCheck.exec(name);
    return match?checkFile(match[1]!):undefined;
}
const stateDirectory=(root:string)=>join(root,'.laoban','state');
async function ordinaryDirectory(path:string,create=false):Promise<boolean>{
    if(create)await mkdir(path,{recursive:true});
    try{
        if(!(await lstat(path)).isDirectory())throw Error('Expected ordinary Laoban state directory: '+path);
        return true;
    }catch(e){if(missing(e)&&!create)return false;throw e;}
}
async function stateRoot(root:string,create=false):Promise<string>{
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

/** Local state belongs to the worktree, not its Git administrative directory.
 * Use the old transaction lock only while migrating. Never overwrite differing
 * old/new files; an interrupted copy can be resumed if the bytes agree. */
export function deliveryState(legacyDirectory:(root:string,gitDirectory?:string)=>Promise<string>,
                              ordinaryBytes:(path:string)=>Promise<Uint8Array>){
    const initialized=new Map<string,Promise<void>>();
    async function optionalBytes(path:string):Promise<Uint8Array|undefined>{
        try{return await ordinaryBytes(path);}catch(e){if(missing(e))return undefined;throw e;}
    }
    async function migrate(root:string,gitDirectory?:string):Promise<void>{
        const legacy=await legacyDirectory(root,gitDirectory),lock=join(legacy,'laoban-delivery.lock');
        const names=await readdir(legacy);
        if(!names.some(name=>destination(name)!==undefined||name==='laoban-delivery.lock'))return;
        await withDeliveryLock(lock,async()=>{
            for(const name of await readdir(legacy)){
                const relative=destination(name);if(!relative)continue;
                const source=join(legacy,name),bytes=await ordinaryBytes(source);
                const target=join(await stateRoot(root,true),relative);
                await ordinaryDirectory(dirname(target),true);
                const retained=await optionalBytes(target);
                if(retained&&!Buffer.from(retained).equals(bytes))
                    throw Error('Conflicting legacy and current Laoban state; reconcile before retrying: '+source+' and '+target);
                if(!retained)await replaceBytes(target,bytes);
                await rm(source);
            }
        });
    }
    async function ready(root:string,gitDirectory?:string):Promise<void>{
        let pending=initialized.get(root);
        if(!pending){
            pending=migrate(root,gitDirectory);
            initialized.set(root,pending);
        }
        try{await pending;}catch(e){initialized.delete(root);throw e;}
    }
    async function path(root:string,name:string,gitDirectory?:string,create=false):Promise<string>{
        await ready(root,gitDirectory);
        const target=join(await stateRoot(root,create),name);
        await ordinaryDirectory(dirname(target),create);
        return target;
    }
    return {
        read:async(root:string,name:string,gitDirectory?:string):Promise<unknown>=>{
            const bytes=await optionalBytes(await path(root,name,gitDirectory));
            return bytes===undefined?undefined:JSON.parse(new TextDecoder().decode(bytes));
        },
        write:async(root:string,name:string,data:unknown,gitDirectory?:string)=>
            replaceBytes(await path(root,name,gitDirectory,true),new TextEncoder().encode(JSON.stringify(data,null,2)+'\n')),
        clearReceipt:async(root:string,gitDirectory?:string)=>rm(await path(root,'delivery.json',gitDirectory),{force:true}),
        lock:async<T>(root:string,work:()=>Promise<T>,gitDirectory?:string):Promise<T>=>
            withDeliveryLock(await path(root,'delivery.lock',gitDirectory,true),work)
    };
}
