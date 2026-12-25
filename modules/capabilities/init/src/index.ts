import {errors,value,flatMapErrorsOr,flatMapErrorsOrK,mapErrorsOr,flattenArrayOfErrorsOr,makeErrorFromException} from '@laoban/errors';
import type {ErrorsOr} from '@laoban/errors';
import type {ArchiveFile} from '@laoban/zip';
import type {EntryKind,PathOperations} from '@laoban/filesystem';

const reserved=/^(?:con|prn|aux|nul|conin\$|conout\$|(?:com|lpt)[1-9¹²³])$/i;
const safeSegment=(part:string):boolean=>!!part&&part!=='.'&&part!=='..'&&!/[\x00-\x1f\x7f-\x9f\\:<>"|?*]/.test(part)&&
    !/[. ]$/.test(part)&&part.toLowerCase()!=='.git'&&!reserved.test(part.split('.')[0]!.trimEnd());
/** A project name is one portable child directory, or the explicit parent itself. */
export const validProjectName=(name:string):boolean=>name==='.'||(!name.includes('/')&&safeSegment(name));
export const validDemoName=(name:string):boolean=>/^[a-z0-9-]+$/.test(name)&&safeSegment(name);
export interface DemoSource{
    listDemos():Promise<ErrorsOr<readonly string[]>>;
    loadDemo(name:string):Promise<ErrorsOr<readonly ArchiveFile[]>>;
}
const checked=Symbol('installation-plan');
const checkedPlans=new WeakSet<InstallationPlan>();
export interface InstallationPlan{
    readonly [checked]:true;readonly files:readonly ArchiveFile[];readonly directories:readonly string[];
    readonly projectDirectories:readonly string[];
}
const parents=(path:string)=>path.split('/').slice(0,-1).map((_,i)=>path.split('/').slice(0,i+1).join('/'));
const order=(a:string,b:string)=>a<b?-1:a>b?1:0;
/** Case-insensitive collision checks are deliberate on every host. */
export const isInstallationPlan=(plan:InstallationPlan):boolean=>checkedPlans.has(plan);
function planFiles(files:readonly ArchiveFile[],projectDirectories:readonly string[]):ErrorsOr<InstallationPlan>{
    const requiredConfigs=projectDirectories.map(dir=>dir==='.'?'.laoban/laoban.yaml':dir+'/.laoban/laoban.yaml');
    const problems:string[]=[],seen=new Map<string,string>(),directories=new Map<string,string>();
    for(const file of files){
        const path=file.path,key=path.toLowerCase();
        if(!path.split('/').every(safeSegment))problems.push('Unsafe demo path: '+path);
        if(seen.has(key))problems.push('Duplicate demo path: '+path);else seen.set(key,path);
        for(const dir of parents(path)){
            const k=dir.toLowerCase(),previous=directories.get(k);
            if(previous!==undefined&&previous!==dir)problems.push('Ambiguous directory spelling: '+dir);
            else directories.set(k,dir);
        }
    }
    for(const [key,dir] of directories)if(seen.has(key))problems.push('File also used as directory: '+dir);
    for(const config of requiredConfigs)if(!files.some(f=>f.path===config))problems.push('Demo is missing '+config);
    if(problems.length)return errors(...problems);
    // Freeze paths and take byte copies so a caller cannot change checked paths
    // by mutating the acquired ArchiveFile array during asynchronous preflight.
    const plan=Object.freeze({[checked]:true as const,
        files:Object.freeze([...files].sort((a,b)=>order(a.path,b.path)).map(f=>Object.freeze({...f,bytes:new Uint8Array(f.bytes)}))),
        directories:Object.freeze([...directories.values()].sort(order)),
        projectDirectories:Object.freeze([...projectDirectories])});
    checkedPlans.add(plan);
    return value(plan);
}
export function planInstallation(files:readonly ArchiveFile[]):ErrorsOr<InstallationPlan>{
    return planFiles(files,['.']);
}
export async function initialisationPlan(source:DemoSource,name:string):Promise<ErrorsOr<InstallationPlan>>{
    if(!validDemoName(name))return errors('Expected a demo name (lowercase letters, digits and hyphens): '+name);
    try{return await flatMapErrorsOrK(await source.loadDemo(name),async files=>planInstallation(files));}
    catch(error){return makeErrorFromException('Load demo '+name,error);}
}
/** Plan all demos as disjoint children of one parent, so the existing
 * installer preflights the entire batch before writing any project. */
export async function initialisationPlanAll(source:DemoSource):Promise<ErrorsOr<InstallationPlan>>{
    try{
        return await flatMapErrorsOrK(await source.listDemos(),async names=>{
            if(!names.length)return errors('No demos available to initialise');
            if(!names.every(validDemoName)||new Set(names).size!==names.length)return errors('Invalid or duplicate demo names in catalogue');
            const sorted=[...names].sort(order);
            const plans=await Promise.all(sorted.map(async name=>mapErrorsOr(await initialisationPlan(source,name),
                plan=>plan.files.map(file=>({...file,path:name+'/'+file.path})))));
            return flatMapErrorsOr(flattenArrayOfErrorsOr(plans),
                files=>planFiles(files.flat(),sorted));
        });
    }catch(error){return makeErrorFromException('Plan all demos',error);}
}
export type ExistingFilePolicy='reject'|'replace';
export interface Destination{
    inspect(path:string):Promise<EntryKind|undefined>;
    createDirectory(path:string):Promise<void>;
    writeNewFile(path:string,bytes:Uint8Array):Promise<void>;
    replaceExistingFile(path:string,bytes:Uint8Array):Promise<void>;
}
/** Complete destination preflight before the first mutation. Writes are not a
 * transaction; a later I/O failure may leave a partial installation. */
export async function install(destination:Destination,plan:InstallationPlan,policy:ExistingFilePolicy='reject'):Promise<ErrorsOr<readonly string[]>>{
    if(!isInstallationPlan(plan))return errors('Expected validated installation plan');
    try{
        const missing:string[]=[],existing=new Set<string>();
        for(const dir of plan.directories){
            const kind=await destination.inspect(dir);
            if(kind===undefined)missing.push(dir);
            else if(kind!=='directory')return errors('Cannot initialise: directory required at '+dir);
        }
        for(const file of plan.files){
            const kind=await destination.inspect(file.path);
            if(kind===undefined)continue;
            if(kind!=='file')return errors('Cannot initialise: '+file.path+' is not an ordinary file; --force cannot replace links or directories');
            if(policy!=='replace')return errors('Cannot initialise: '+file.path+' already exists. Use --force to replace matching demo files and preserve unrelated paths.');
            existing.add(file.path);
        }
        for(const dir of missing)await destination.createDirectory(dir);
        for(const file of plan.files){
            if(existing.has(file.path))await destination.replaceExistingFile(file.path,file.bytes);
            else await destination.writeNewFile(file.path,file.bytes);
        }
        return value(plan.files.map(f=>f.path));
    }catch(error){return makeErrorFromException('Install demo',error);}
}
export const initialise=(destination:Destination,source:DemoSource,name:string,policy:ExistingFilePolicy='reject')=>
    initialisationPlan(source,name).then(plan=>flatMapErrorsOrK(plan,p=>install(destination,p,policy)));

export interface InitServices {
    readonly paths:Pick<PathOperations,'resolve'>;
    source(root:string|undefined):DemoSource;
    nuke(directory:string,plan:InstallationPlan,demoRoot:string|undefined):Promise<ErrorsOr<{directory:string;files:readonly string[]}>>;
    install(directory:string,plan:InstallationPlan,policy:ExistingFilePolicy):Promise<ErrorsOr<{directory:string;files:readonly string[]}>>;
}
