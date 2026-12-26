import {nativePathOperations,readLocalDirectoryEntries,renameLocalFile} from '@laoban/filesystem-local';
const files={paths:nativePathOperations,readDirectoryEntries:readLocalDirectoryEntries,rename:renameLocalFile};
import {localWorkerStore,startLocalWorker,newWorkerRegistration} from '../src/index';
import {writeFile,readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
(async()=>{
    const directory=process.argv[2];
    if(!directory)throw Error('Expected worker communication directory');
    const store=await localWorkerStore(directory,files);
    const identity=newWorkerRegistration();
    await startLocalWorker(store,identity,{heartbeatMs:30,pollMs:15,expiryMs:400},()=>console.log(identity.id),async(jcl,dir)=>{
        const arg=jcl.args[0];
        if(arg===undefined)throw Error('Expected a job argument');
        await writeFile(join(dir,'evidence.log'),arg);
        if(arg==='hold'){
            for(;;){try{await readFile(join(dir,'release'));break;}catch(e){if(!(e instanceof Error&&'code' in e&&e.code==='ENOENT'))throw e;}await delay(15);}
        }
        if(arg==='throw')throw Error('injected exception');
        return arg==='fail'?{status:'failed',reason:'injected failure'}:{status:'succeeded'};
    });
})().catch(e=>{console.error(e);process.exitCode=1;});
