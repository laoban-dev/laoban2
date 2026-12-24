// Called after TypeScript compilation, including after deleting dist.
import {mkdtemp,mkdir,rename,rm,writeFile,readFile} from 'node:fs/promises';
import {join,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {valueOrThrow} from 'laoban-errors';
import {encodeArchive} from 'laoban-zip-io';
import {directoryDemoSource,embeddedCatalogueDirectory,digest} from '../dist/local.js';
import {initialisationPlan} from '../dist/index.js';
const source=directoryDemoSource(fileURLToPath(new URL('../../../../demos/',import.meta.url)));
const destination=embeddedCatalogueDirectory;
await mkdir(dirname(destination),{recursive:true});
const temporary=await mkdtemp(join(dirname(destination),'.demo-build-'));
try{
    const names=valueOrThrow(await source.listDemos()),demos=[];
    for(const name of names){
        const plan=valueOrThrow(await initialisationPlan(source,name));
        // Fixed local DOS time gives stable archives across rebuilds.
        const bytes=await encodeArchive(plan.files.map(file=>({...file,modifiedAt:new Date(2000,0,1)})));
        await writeFile(join(temporary,name+'.zip'),bytes,{flag:'wx'});
        demos.push({name,sha256:digest(bytes)});
    }
    for(const required of ['standard','typescript'])if(!names.includes(required))throw Error('Missing built-in demo: '+required);
    const manifest=JSON.stringify({schema:1,demos},null,2)+'\n';
    await writeFile(join(temporary,'index.json'),manifest);
    let unchanged=false;
    try{
        unchanged=await readFile(join(destination,'index.json'),'utf8')===manifest;
        if(unchanged)for(const demo of demos){
            if(digest(await readFile(join(destination,demo.name+'.zip')))!==demo.sha256){unchanged=false;break;}
        }
    }catch(error){
        if(error?.code!=='ENOENT')throw error;
        unchanged=false;
    }
    if(!unchanged){
        await rm(destination,{recursive:true,force:true});await rename(temporary,destination);
    }
    if(!process.argv.includes('--quiet'))console.log('Packaged demos: '+names.join(', '));
}finally{await rm(temporary,{recursive:true,force:true});}
