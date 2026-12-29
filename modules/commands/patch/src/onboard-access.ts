import {isDocumentObject,readLocalDocument} from '@laoban/config-discovery';
import type {LocalFileAccess,StructuredFileFormats} from '@laoban/config-discovery';
import {isErrors,valueOrThrow} from '@laoban/errors';
import type {ErrorsOr} from '@laoban/errors';
import type {PatchServices} from './index';
import {nonblank} from './delivery/validation';
import {configPath,projectName,sourceInventory,isOnboardCandidate} from './onboard-model';

type EntryKind=NonNullable<Awaited<ReturnType<LocalFileAccess['inspect']>>>;
export type Removal=readonly [path:string,kind:EntryKind];
export interface OnboardAccess{
    sourcePaths(root:string):Promise<readonly string[]>;
    stage(root:string,paths:readonly string[]):Promise<void>;
    removeThreadTag(root:string,thread:string,revision:string):Promise<void>;
    resources():Promise<ErrorsOr<readonly {path:string;bytes:Uint8Array}[]>>;
    createConfig(root:string,path:string,bytes:Uint8Array):Promise<void>;
    createText(path:string,text:string):Promise<void>;
    replaceText(path:string,text:string):Promise<void>;
    planTree(path:string,files:LocalFileAccess):Promise<ErrorsOr<readonly Removal[]>>;
    apply(root:string,plan:readonly Removal[]):Promise<ErrorsOr<void>>;
}
export type OnboardServices=PatchServices & {readonly onboard:OnboardAccess};
export const entry=(files:LocalFileAccess,path:string)=>(files.inspectEntry??files.inspect)(path);
export const absolute=(files:LocalFileAccess,root:string,path:string)=>files.paths.join(root,...path.split('/'));
export const relative=(files:LocalFileAccess,root:string,path:string)=>files.paths.relative(root,path).split(files.paths.sep).join('/');
export async function optionalText(files:LocalFileAccess,path:string){
    const kind=await entry(files,path);
    if(kind===undefined)return undefined;
    if(kind!=='file')throw Error('Expected ordinary file: '+path);
    return new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(await files.readBytes(path));
}
async function optionalDocument(files:LocalFileAccess,formats:StructuredFileFormats,path:string){
    if(await entry(files,path)!=='file')return undefined;
    const doc=await readLocalDocument(files.paths,files.readBytes,path,formats);
    return !isErrors(doc)&&isDocumentObject(doc.value)?doc.value:undefined;
}

/** Git supplies tracked/nonignored candidates; exclude nested project boundaries
 * and linked ancestors before inspecting any target. Cache each directory once. */
export async function ownedSourcePaths(s:OnboardServices,root:string){
    const files=s.configFiles,cache=new Map<string,Promise<boolean>>();
    const owned=(directory:string):Promise<boolean>=>{
        if(!directory||directory==='.')return Promise.resolve(true);
        const found=cache.get(directory);if(found)return found;
        const work=(async()=>{
            const parent=directory.split('/').slice(0,-1).join('/');
            if(!await owned(parent)||directory==='.laoban')return false;
            const dir=absolute(files,root,directory);
            return await entry(files,dir)==='directory'&&
                await entry(files,files.paths.join(dir,'.git'))===undefined&&
                await entry(files,files.paths.join(dir,'.laoban'))===undefined;
        })();
        cache.set(directory,work);return work;
    };
    const paths:string[]=[];
    for(const path of (await s.onboard.sourcePaths(root)).filter(isOnboardCandidate)){
        if(await owned(path.split('/').slice(0,-1).join('/'))&&await entry(files,absolute(files,root,path))==='file')paths.push(path);
    }
    return paths;
}
export async function onboardingStatus(s:OnboardServices,root:string){
    const files=s.configFiles,path=(p:string)=>absolute(files,root,p);
    const marker=await entry(files,path('.laoban'));
    if(marker!==undefined&&marker!=='directory')throw Error('Expected ordinary .laoban directory');
    const config=marker==='directory'?await optionalDocument(files,s.formats,path(configPath)):undefined;
    const manifest=await optionalDocument(files,s.formats,path('package.json'));
    const inventory=sourceInventory(await ownedSourcePaths(s,root));
    const templatePath=path('.laoban/templates');
    const templates=marker==='directory'&&await entry(files,templatePath)==='directory'
        ?(await files.readDirectoryEntries!(templatePath)).filter(e=>e.kind==='directory').map(e=>e.name).sort():[];
    const has=(p:string)=>marker==='directory'?entry(files,path(p)).then(kind=>kind==='file'):Promise.resolve(false);
    const components=await has('.laoban/components.yaml'),debt=await has('.laoban/debt.yaml');
    const componentDefinitions=components?await optionalDocument(files,s.formats,path('.laoban/components.yaml')):undefined;
    const pin=nonblank(manifest?.packageManager)?manifest.packageManager:undefined;
    const legacy=await entry(files,path('laoban.json'))!==undefined||inventory.legacyDescriptors.length>0;
    return {root,project:projectName(config?.name,manifest?.name,files.paths.basename(root)),marker:marker!==undefined,legacy,
        configured:nonblank(config?.name),dirty:!!await s.patchAccess.status(root),templates,components,
        componentNames:componentDefinitions?Object.keys(componentDefinitions).sort():[],debt,...inventory,
        ...(pin?{packageManagerPin:pin}:{})};
}
export const requireClean=async(s:OnboardServices,root:string)=>{
    await s.patchAccess.idle(root);
    if(await s.patchAccess.status(root))throw Error('Working tree or index is not clean; review and commit changes first');
    return s.patchAccess.head(root);
};
export async function writeText(s:OnboardServices,path:string,previous:string|undefined,next:string){
    if(await optionalText(s.configFiles,path)!==previous)throw Error('File changed during onboarding: '+path);
    if(previous===undefined)await s.onboard.createText(path,next);
    else await s.onboard.replaceText(path,next);
}
export const resources=async(s:OnboardServices,paths:readonly string[])=>{
    const bundled=valueOrThrow(await s.onboard.resources());
    return paths.map(path=>{
        const matches=bundled.filter(f=>f.path===path);
        if(matches.length!==1)throw Error('Missing or duplicate packaged onboarding resource: '+path);
        return matches[0]!;
    });
};

/** Packaged examples are reference members, never installed into the project. */
export async function onboardingReference(access:OnboardAccess){
    const demo=valueOrThrow(await access.resources());
    return demo.filter(f=>f.path===configPath||f.path==='.laoban/components.yaml'||f.path.endsWith('/module.laoban.yaml')||
        /^\.laoban\/(?:templates|bundles|reporters)\//.test(f.path))
        .map(f=>({path:'.laoban/handover/reference/typescript/'+f.path,bytes:f.bytes}));
}
