import {nativePathOperations,readLocalDirectoryEntries,renameLocalFile} from '@laoban/filesystem-local';
const files={paths:nativePathOperations,readDirectoryEntries:readLocalDirectoryEntries,rename:renameLocalFile};
import {localWorkerStore,startLocalWorker,newWorkerRegistration} from '../src/index';
import {writeFile,readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
(async()=>{
    const store=await localWorkerStore(process.argv[2],files);
    const identity=newWorkerRegistration();
    await startLocalWorker(store,identity,{heartbeatMs:30,pollMs:15,expiryMs:400},()=>console.log(identity.id),async(jcl,dir)=>{
        await writeFile(join(dir,'evidence.log'),jcl.args[0]);
        if(jcl.args[0]==='hold'){
            for(;;){try{await readFile(join(dir,'release'));break;}catch(e){if(e.code!=='ENOENT')throw e;}await delay(15);}
        }
        if(jcl.args[0]==='throw')throw Error('injected exception');
        return jcl.args[0]==='fail'?{status:'failed',reason:'injected failure'}:{status:'succeeded'};
    });
})().catch(e=>{console.error(e);process.exitCode=1;});
