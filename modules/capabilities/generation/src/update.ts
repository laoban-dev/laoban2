import {errors, value, isErrors, flatMapErrorsOr, flatMapErrorsOrK, mapErrorsOr, flattenArrayOfErrorsOr, makeErrorFromException} from '@laoban/errors';
import type {ErrorsOr} from '@laoban/errors';
import type {LocalFileAccess} from '@laoban/config-discovery';
import type {ModuleContext} from '@laoban/module-discovery';
import {portablePath} from '@laoban/template-config';
import {acquireGenerationSources, generateModule} from './generate';
import type {GeneratedFile, GeneratedFiles, GenerationOptions} from './generate';

export type Observation = {readonly kind:'missing'} | {readonly kind:'directory'} | {readonly kind:'file';readonly bytes:Uint8Array};
export type UpdateAction = 'create'|'replace'|'unchanged'|'preserve'|'skip-initialised';
export interface FileUpdate {
    readonly target:string;
    readonly ownership:GeneratedFile['ownership'];
    readonly action:UpdateAction;
    readonly bytes:Uint8Array;
    readonly reason?:string;
}
export interface ModuleUpdate {
    readonly name:string;
    readonly directory:string;
    readonly template?:string;
    readonly files:readonly FileUpdate[];
    readonly observations:ReadonlyMap<string,Observation>;
}
export interface UpdatePlan {readonly modules:readonly ModuleUpdate[]}
/** Relative paths within one owning module. Implementations must reject linked
 * ancestors and foreign module/workspace boundaries, not follow them. */
export interface UpdateAccess {
    observe(directory:string,target:string):Promise<Observation>;
    write(directory:string,target:string,bytes:Uint8Array,expected:Observation):Promise<void>;
}
const order=(a:string,b:string)=>a<b?-1:a>b?1:0;
export const sameBytes=(a:Uint8Array,b:Uint8Array):boolean=>a.length===b.length&&a.every((b1,i)=>b1===b[i]);
export const sameObservation=(a:Observation,b:Observation):boolean=>
    a.kind===b.kind&&(a.kind!=='file'||(b.kind==='file'&&sameBytes(a.bytes,b.bytes)));
const copyObservation=(o:Observation):Observation=>o.kind==='file'?{kind:'file',bytes:new Uint8Array(o.bytes)}:{kind:o.kind};
export function decideFileUpdate(file:GeneratedFile,existing:Observation):ErrorsOr<FileUpdate>{
    if(existing.kind==='directory')return errors('Expected ordinary file or missing target: '+file.target);
    const action=existing.kind==='missing'?'create':sameBytes(file.bytes,existing.bytes)?'unchanged':
        file.ownership==='managed'?'replace':'preserve';
    return value({target:file.target,ownership:file.ownership,action,bytes:new Uint8Array(file.bytes)});
}
const checkedTarget=(target:string)=>portablePath(target,true);
const getObservation=(observations:ReadonlyMap<string,Observation>,path:string):ErrorsOr<Observation>=>{
    const existing=observations.get(path);
    return existing===undefined?errors('Missing target observation: '+path):value(existing);
};
/** Exact target/parent aliases (including directory spelling) are rejected even
 * for a caller-provided GeneratedFiles not produced by generateModule. */
export function validateUpdateTargets(generated:GeneratedFiles):ErrorsOr<void>{
    const targets=[...generated.files,...generated.initialise.flatMap(g=>g.files)].map(f=>f.target);
    const files=new Map<string,string>(),dirs=new Map<string,string>();
    for(const target of targets){
        const checked=checkedTarget(target);if(isErrors(checked))return checked;
        const key=target.toLowerCase();
        if(files.has(key))return errors('Conflicting update targets: '+files.get(key)+' and '+target);
        files.set(key,target);
        const parts=target.split('/');
        for(let i=1;i<parts.length;i++){
            const dir=parts.slice(0,i).join('/'),lower=dir.toLowerCase(),previous=dirs.get(lower);
            if(previous!==undefined&&previous!==dir)return errors('Ambiguous directory spelling: '+previous+' and '+dir);
            dirs.set(lower,dir);
        }
    }
    for(const [key,dir] of dirs)if(files.has(key))return errors('File/parent target collision: '+dir);
    for(const group of generated.initialise){
        const checked=checkedTarget(group.whenMissing);if(isErrors(checked))return checked;
        const sentinel=group.whenMissing.toLowerCase();
        const target=files.get(sentinel);
        if(target!==undefined&&!group.files.some(f=>f.target===group.whenMissing))
            return errors('Initialisation sentinel is generated outside its own group: '+group.whenMissing);
        if(group.files.some(f=>f.ownership!=='create-if-missing'))return errors('Initialisation must use create-if-missing ownership');
    }
    return value(undefined);
}
/** Pure, deterministic generation-vs-snapshot diff. The sentinel is evaluated
 * against the pre-update snapshot, and an existing ordinary sentinel skips the
 * entire group. A sentinel created by a group is written last. */
export function planModuleUpdate(name:string,directory:string,template:string,generated:GeneratedFiles,observations:ReadonlyMap<string,Observation>):ErrorsOr<ModuleUpdate>{
    return flatMapErrorsOr(validateUpdateTargets(generated),()=>{
        const used=new Map<string,Observation>();
        const observe=(path:string)=>mapErrorsOr(getObservation(observations,path),o=>{used.set(path,copyObservation(o));return o;});
        const plan=(file:GeneratedFile)=>flatMapErrorsOr(observe(file.target),existing=>decideFileUpdate(file,existing));
        return flatMapErrorsOr(flattenArrayOfErrorsOr(generated.files.map(plan)),ordinary=>
            mapErrorsOr(flattenArrayOfErrorsOr(generated.initialise.map(group=>
                flatMapErrorsOr(observe(group.whenMissing),sentinel=>{
                    if(sentinel.kind!=='missing')return value(group.files.map(f=>({target:f.target,ownership:f.ownership,
                        bytes:new Uint8Array(f.bytes),action:'skip-initialised' as const,reason:'Sentinel exists: '+group.whenMissing})));
                    return flattenArrayOfErrorsOr([...group.files].sort((a,b)=>Number(a.target===group.whenMissing)-Number(b.target===group.whenMissing)).map(plan));
                }))),groups=>({name,directory,template,files:[...ordinary,...groups.flat()],observations:used})));
    });
}
export async function captureModuleUpdate(access:UpdateAccess,name:string,directory:string,template:string,generated:GeneratedFiles):Promise<ErrorsOr<ModuleUpdate>>{
    const validated=validateUpdateTargets(generated);if(isErrors(validated))return validated;
    try{
        const observed=new Map<string,Observation>();
        const observe=async(target:string)=>{
            if(!observed.has(target))observed.set(target,copyObservation(await access.observe(directory,target)));
            return observed.get(target)!;
        };
        for(const file of generated.files)await observe(file.target);
        for(const group of generated.initialise)
            if((await observe(group.whenMissing)).kind==='missing')
                for(const file of group.files)await observe(file.target);
        return planModuleUpdate(name,directory,template,generated,observed);
    }catch(e){return makeErrorFromException('Preflight '+directory,e);}
}
/** All selected modules are generated and preflighted before any write.
 * A legacy module with no effective template is explicitly skipped. */
export async function prepareUpdates(files:LocalFileAccess,access:UpdateAccess,contexts:readonly ModuleContext[],options:GenerationOptions={}):Promise<ErrorsOr<UpdatePlan>>{
    const results:ErrorsOr<ModuleUpdate>[]=[];
    // One source snapshot per invocation, including shared ancestor files.
    const reads=new Map<string,Promise<Uint8Array>>();
    const sources:LocalFileAccess={...files,readBytes:path=>{
        let pending=reads.get(path);
        if(pending===undefined){pending=Promise.resolve().then(()=>files.readBytes(path)).then(bytes=>new Uint8Array(bytes));reads.set(path,pending);}
        return pending;
    }};
    for(const context of [...contexts].sort((a,b)=>order(a.module.directory,b.module.directory))){
        const {module}=context,template=module.effectiveTemplate;
        if(template===undefined){results.push(value({name:module.name,directory:module.directory,files:[],observations:new Map()}));continue;}
        results.push(await flatMapErrorsOrK(await acquireGenerationSources(sources,template),async bytes=>
            flatMapErrorsOrK(generateModule(context,template,bytes,options),generated=>
                captureModuleUpdate(access,module.name,module.directory,template.name,generated))));
    }
    return flatMapErrorsOr(flattenArrayOfErrorsOr(results),modules=>{
        const targets=new Map<string,string>();
        for(const module of modules)for(const file of module.files){
            const path=module.directory==='.'?file.target:module.directory+'/'+file.target,key=path.toLowerCase();
            if(targets.has(key))return errors('Conflicting workspace update targets: '+targets.get(key)+' and '+path);
            targets.set(key,path);
        }
        for(const [key,path] of targets){
            const parts=key.split('/');
            for(let i=1;i<parts.length;i++)if(targets.has(parts.slice(0,i).join('/')))return errors('Workspace file/parent target collision: '+path);
        }
        return value({modules});
    });
}
/** Recheck the complete snapshot before writing anything. The adapter also
 * checks each write immediately before mutation. This is not a transaction;
 * later I/O failures are reported with the paths already written. */
export async function applyUpdates(access:UpdateAccess,plan:UpdatePlan):Promise<ErrorsOr<readonly string[]>>{
    const written:string[]=[];
    try{
        for(const module of plan.modules)for(const [target,expected] of module.observations)
            if(!sameObservation(expected,await access.observe(module.directory,target)))return errors('Update plan is stale: '+module.directory+'/'+target);
        for(const module of plan.modules)for(const file of module.files){
            if(file.action!=='create'&&file.action!=='replace')continue;
            const expected=module.observations.get(file.target);
            if(expected===undefined)return errors('Missing expected observation: '+file.target);
            await access.write(module.directory,file.target,file.bytes,expected);
            written.push(module.directory==='.'?file.target:module.directory+'/'+file.target);
        }
        return value(written);
    }catch(e){return makeErrorFromException('Apply update (already written: '+(written.join(', ')||'none')+')',e);}
}
