import {decodeDocument,encodeDocument,editDocumentFields,isDocumentObject} from '@laoban/config-discovery';
import type {DocumentObject,DocumentValue} from '@laoban/config-discovery';
import {duplicateModuleNameErrors,encodeVersionState,nonBlank,parseModule} from '@laoban/module-discovery';
import {parseVersionState,setVersionState} from '@laoban/script-config';
import {errors,isErrors,value,valueOrThrow} from '@laoban/errors';
import type {ErrorsOr} from '@laoban/errors';
import type {ExecutionContext} from '@laoban/observability';
import {reportOutcome} from '@laoban/command-support';
import {discoverMigration,findMigrationRoot} from './migration-inventory';
import {migrateModuleBuild} from './migration-builds';
import type {MigrationCommandServices} from './index';

export type MigrationObservation = {readonly kind:'missing'|'directory'}|{readonly kind:'file';readonly bytes:Uint8Array};
/** Create plus explicitly checked compilation repair. Native composition uses the guarded update adapter. */
export interface MigrationAccess {
    observe(directory:string,filename:string):Promise<MigrationObservation>;
    create(directory:string,filename:string,bytes:Uint8Array):Promise<void>;
    replace?(directory:string,filename:string,bytes:Uint8Array,expected:Extract<MigrationObservation,{kind:'file'}>):Promise<void>;
}
export interface MigrationConvertOptions {readonly directory?:string;readonly dryRun?:boolean;readonly full?:boolean;readonly json?:boolean}

export function sameDocument(a:DocumentValue,b:DocumentValue):boolean{
    if(a===b)return true;
    if(Array.isArray(a))return Array.isArray(b)&&a.length===b.length&&a.every((v,i)=>sameDocument(v,b[i]!));
    if(!isDocumentObject(a)||!isDocumentObject(b))return false;
    return Object.keys(a).length===Object.keys(b).length&&Object.keys(a).every(k=>Object.hasOwn(b,k)&&sameDocument(a[k]!,b[k]!));
}
export function sameObservation(a:MigrationObservation,b:MigrationObservation):boolean{
    return a.kind===b.kind&&(a.kind!=='file'||b.kind==='file'&&a.bytes.length===b.bytes.length&&a.bytes.every((v,i)=>v===b.bytes[i]));
}

/** Module-level metadata is retained; the legacy guard dictionary becomes
 * ordinary V2 module fields, irrespective of the guard's name or value. */
export function convertLegacyModule(path:string,document:DocumentValue):ErrorsOr<DocumentObject>{
    if(!isDocumentObject(document)||!nonBlank(document.name)||!nonBlank(document.template))
        return errors(path+': expected module object with name and template');
    const {guards,...fields}=document;
    if(guards!==undefined&&!isDocumentObject(guards))return errors(path+': guards must be an object');
    if(fields.packageJson!==undefined&&!isDocumentObject(fields.packageJson))return errors(path+': packageJson must be an object');
    const conflicts=Object.entries(guards??{}).filter(([key,v])=>key==='guards'||Object.hasOwn(fields,key)&&!sameDocument(fields[key]!,v));
    if(conflicts.length)return errors(...conflicts.map(([key])=>path+': guard conflicts with module field '+key));
    const converted={...fields,...guards};
    const validated=parseModule(path,converted);
    return isErrors(validated)?validated:value(converted);
}

interface Conversion {
    readonly directory:string;
    readonly source:string;
    readonly target:string;
    readonly kind:'module'|'version';
    readonly action:'create'|'replace'|'unchanged';
    readonly sourceBefore:MigrationObservation;
    readonly targetBefore:MigrationObservation;
    readonly bytes:Uint8Array;
}
const relativeName=(directory:string,name:string)=>directory==='.'?name:directory+'/'+name;
const fileBytes=(observation:MigrationObservation,path:string)=>{
    if(observation.kind!=='file')throw Error('Expected ordinary file: '+path);
    return observation.bytes;
};

export async function migrationConvert(context:ExecutionContext,services:MigrationCommandServices,options:MigrationConvertOptions){
    const report=<T>(r:ErrorsOr<T>)=>reportOutcome(r,services.error);
    const root=report(await findMigrationRoot(services.configFiles,services.migrationPaths,options.directory??services.cwd()));
    const inventory=await discoverMigration(services.configFiles,services.migrationPaths,services.formats,root,services.loadWorkspace,services.executors?.syntax,services.legacyResources);
    if(inventory.project.legacy.state!=='valid')report(errors('Conversion requires a valid legacy laoban.json'));
    if(inventory.project.state==='invalid'||inventory.project.state==='conflict')report(errors('Invalid or conflicting project configuration; inspect migration status'));
    const problems=inventory.diagnostics.filter(d=>d.severity==='error'&&['scan-failed','duplicate-legacy-module','duplicate-current-module'].includes(d.code)).map(d=>d.path+': '+d.message);
    for(const m of inventory.modules)if(m.state==='invalid'||m.state==='conflict')problems.push(m.directory+': '+m.state+' module; inspect migration status');
    if(inventory.version.state==='invalid'||inventory.version.state==='conflict')problems.push('Invalid or conflicting version configuration; inspect migration status');
    const names=inventory.modules.flatMap(m=>{
        const name=m.legacy.name??m.current.name;
        return name?[{name,file:m.legacy.name?m.legacy.path:m.current.path}]:[];
    });
    problems.push(...duplicateModuleNameErrors(names));
    if(problems.length)report(errors(...problems));
    if(!services.migrationAccess)throw Error('Migration write access is unavailable');
    const access=services.migrationAccess(root);
    const plan:Conversion[]=[];
    async function prepare(directory:string,source:string,target:string,kind:Conversion['kind']){
        const label=relativeName(directory,source),targetLabel=relativeName(directory,target);
        try{
            const sourceBefore=await access.observe(directory,source),targetBefore=await access.observe(directory,target);
            const input=fileBytes(sourceBefore,label);
            let bytes:Uint8Array;
            let repair=false;
            if(kind==='module'){
                const previous=valueOrThrow(convertLegacyModule(label,valueOrThrow(decodeDocument(services.configFiles.paths,label,input,services.formats))));
                const converted=migrateModuleBuild(previous);
                bytes=valueOrThrow(encodeDocument(services.configFiles.paths,targetLabel,converted,services.formats));
                // Verify serialisation before writing (including injected codecs).
                if(!sameDocument(converted,valueOrThrow(decodeDocument(services.configFiles.paths,targetLabel,bytes,services.formats))))throw Error('Serialisation changed module contents');
                if(targetBefore.kind==='file'){
                    const current=valueOrThrow(decodeDocument(services.configFiles.paths,targetLabel,targetBefore.bytes,services.formats));
                    if(!sameDocument(converted,current)){
                        if(!sameDocument(previous,current)||!access.replace)throw Error('Existing module differs from proposed conversion; leaving it untouched');
                        const pkg=converted.packageJson;
                        if(!isDocumentObject(pkg)||!isDocumentObject(pkg.scripts)||typeof pkg.scripts.build!=='string')
                            throw Error('Invalid compilation repair');
                        bytes=valueOrThrow(editDocumentFields(services.configFiles.paths,targetLabel,targetBefore.bytes,
                            [{path:['packageJson','scripts','build'],value:pkg.scripts.build}],services.formats));
                        if(!sameDocument(converted,valueOrThrow(decodeDocument(services.configFiles.paths,targetLabel,bytes,services.formats))))
                            throw Error('Compilation repair modified unrelated module metadata');
                        repair=true;
                    }
                }
            }else{
                const state=valueOrThrow(setVersionState(new TextDecoder('utf-8',{fatal:true}).decode(input).trim()));
                bytes=valueOrThrow(encodeVersionState(services.configFiles.paths,state,services.formats));
                if(!sameDocument({...state},valueOrThrow(decodeDocument(services.configFiles.paths,targetLabel,bytes,services.formats))))throw Error('Serialisation changed version state');
                if(targetBefore.kind==='file'){
                    const current=valueOrThrow(parseVersionState(valueOrThrow(decodeDocument(services.configFiles.paths,targetLabel,targetBefore.bytes,services.formats))));
                    if(current.version!==state.version)throw Error('Existing version differs from legacy version; leaving it untouched');
                }
            }
            if(targetBefore.kind==='directory')throw Error('Target is a directory');
            plan.push({directory,source,target,kind,action:targetBefore.kind==='missing'?'create':repair?'replace':'unchanged',sourceBefore,targetBefore,bytes});
        }catch(e){problems.push(targetLabel+': '+String(e));}
    }
    for(const module of inventory.modules)if(module.legacy.state==='valid')
        await prepare(module.directory,'package.details.json','module.laoban.yaml','module');
    if(inventory.version.legacy.state==='valid')await prepare('.','version.txt','.laoban/version.yaml','version');
    if(problems.length)report(errors(...problems));
    const verify=async(p:Conversion)=>{
        for(const [name,before] of [[p.source,p.sourceBefore],[p.target,p.targetBefore]] as const)
            if(!sameObservation(before,await access.observe(p.directory,name)))throw Error('Migration input or target changed: '+relativeName(p.directory,name)+'; retry conversion');
    };
    // Preflight every selected file before any write; a second check plus
    // exclusive creation protects individual destinations during application.
    if(!options.dryRun){
        for(const p of plan)await verify(p);
        for(const p of plan)if(p.action!=='unchanged'){
            await verify(p);
            if(p.action==='create')await access.create(p.directory,p.target,p.bytes);
            else if(p.targetBefore.kind==='file')await access.replace!(p.directory,p.target,p.bytes,p.targetBefore);
        }
    }
    const files=plan.map(p=>({kind:p.kind,source:relativeName(p.directory,p.source),target:relativeName(p.directory,p.target),action:p.action}));
    const counts=(kind:Conversion['kind'])=>({create:files.filter(f=>f.kind===kind&&f.action==='create').length,unchanged:files.filter(f=>f.kind===kind&&f.action==='unchanged').length,...(files.some(f=>f.kind===kind&&f.action==='replace')?{replace:files.filter(f=>f.kind===kind&&f.action==='replace').length}:{})});
    const result={root:inventory.root,dryRun:!!options.dryRun,modules:counts('module'),version:counts('version'),files};
    const text=options.json?JSON.stringify(result)+'\n':
        'Migration conversion'+(options.dryRun?' (dry run)':'')+': '+inventory.root+'\n'+
        'Module descriptors: '+result.modules.create+(options.dryRun?' to create':' created')+', '+result.modules.unchanged+' unchanged'+(result.modules.replace?', '+result.modules.replace+' repaired':'')+'\n'+
        'Version configuration: '+result.version.create+(options.dryRun?' to create':' created')+', '+result.version.unchanged+' unchanged\n'+
        (options.full?files.map(f=>'  '+f.action+' '+f.target+' (from '+f.source+')\n').join(''):'');
    context.output(text);
    return result;
}
