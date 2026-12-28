import type {DocumentObject} from '@laoban/config-discovery';
import {compareText,duplicateModuleNameErrors,moduleDetailsName,nonBlank,parseModule} from '@laoban/module-discovery';
import {migrationPair,migrationFindings} from './migration-evidence';
import type {MigrationDiagnostic,MigrationModule} from './migration-evidence';
import type {AcquiredFile,migrationSourceAccess} from './migration-source-access';
import type {LegacyRegistrations} from './migration-legacy-project-inventory';
import {validateLegacyModule} from './migration-document-validation';

type Source=ReturnType<typeof migrationSourceAccess>;
type Entries=Awaited<ReturnType<Source['list']>>;
const legacyName='package.details.json',currentName=moduleDetailsName;
const skipped=new Set(['.git','.laoban','node_modules','dist','dist-newstyle','.stack-work','.idea']);
const boundaryNames=new Set(['.git','.laoban','laoban.json']);
const descriptorName=(name:string)=>name===legacyName||name===currentName;
const nestedProject=(entries:Entries)=>entries.some(e=>boundaryNames.has(e.name));
const childDirectories=(entries:Entries)=>entries.filter(e=>e.kind==='directory'&&!skipped.has(e.name.toLowerCase())&&!descriptorName(e.name))
    .map(e=>e.name).sort(compareText);

interface LegacyRegistry {
    readonly registrations:LegacyRegistrations;
    readonly parentsUnresolved:boolean;
}
interface PackageDescriptor {readonly directory:string;readonly path:string;readonly document:DocumentObject}

function templateFindings(old:AcquiredFile,registry:LegacyRegistry):MigrationDiagnostic[]{
    const template=old.file.template;
    if(!template||registry.registrations.has(template))return [];
    return registry.parentsUnresolved?
        [{severity:'warning',code:'unresolved-module-template',path:old.file.path,message:'Template may be declared by an unresolved parent: '+template}]:
        [{severity:'error',code:'unknown-legacy-template',path:old.file.path,message:'Unregistered template: '+template}];
}

/** Pair readable identity even when a descriptor is invalid. Pair state itself
 * is decided by the existing ordered evidence rules, not by findings severity. */
export function moduleEvidence(directory:string,old:AcquiredFile,fresh:AcquiredFile,registry:LegacyRegistry,packageCompatibility:boolean){
    const conflict=nonBlank(old.file.name)&&nonBlank(fresh.file.name)&&old.file.name!==fresh.file.name;
    const diagnostics:MigrationDiagnostic[]=[...old.diagnostics,...fresh.diagnostics];
    if(conflict)diagnostics.push({severity:'error',code:'module-identity-conflict',path:fresh.file.path,
        message:'Legacy and current module names differ: '+old.file.name+' / '+fresh.file.name});
    diagnostics.push(...templateFindings(old,registry));
    const descriptor=fresh.document?fresh:old;
    const packageDescriptor:PackageDescriptor|undefined=packageCompatibility&&descriptor.document?
        {directory,path:descriptor.file.path,document:descriptor.document}:undefined;
    return {module:{directory,...migrationPair(old.file,fresh.file,conflict)},diagnostics,packageDescriptor};
}

async function acquireModule(source:Source,dir:string,registry:LegacyRegistry,packageCompatibility:boolean){
    const a=source.childPath(dir,legacyName),b=source.childPath(dir,currentName);
    const old=await source.document(a,d=>validateLegacyModule(source.label(a),d));
    const fresh=await source.document(b,d=>migrationFindings('invalid-current-module',source.label(b),parseModule(source.label(b),d)));
    return moduleEvidence(source.label(dir),old,fresh,registry,packageCompatibility);
}

function duplicateFindings(modules:readonly MigrationModule[],rootLabel:string):MigrationDiagnostic[]{
    return (['legacy','current'] as const).flatMap(side=>
        duplicateModuleNameErrors(modules.flatMap(m=>m[side].name?[{name:m[side].name!,file:m[side].path}]:[]))
            .map(message=>({severity:'error',code:'duplicate-'+side+'-module',path:rootLabel,message})));
}

/** Deliberately inventory ignored descriptors, not just discoverable V2 modules.
 * Skip template trees, nested projects, build/dependency folders and links. */
export async function discoverMigrationModules(source:Source,root:string,excluded:ReadonlySet<string>,
    registry:LegacyRegistry,packageCompatibility:boolean){
    const modules:MigrationModule[]=[],packageDescriptors:PackageDescriptor[]=[],diagnostics:MigrationDiagnostic[]=[];
    async function walk(dir:string):Promise<void>{
        if(excluded.has(dir))return;
        let entries:Entries;
        try{entries=await source.list(dir);}
        catch(e){diagnostics.push({severity:'error',code:'scan-failed',path:source.label(dir),message:String(e)});return;}
        if(dir!==root&&nestedProject(entries))return;
        if(entries.some(e=>descriptorName(e.name))){
            const found=await acquireModule(source,dir,registry,packageCompatibility);
            modules.push(found.module);diagnostics.push(...found.diagnostics);
            if(found.packageDescriptor)packageDescriptors.push(found.packageDescriptor);
        }
        for(const name of childDirectories(entries))await walk(source.childPath(dir,name));
    }
    await walk(root);
    diagnostics.push(...duplicateFindings(modules,source.label(root)));
    return {modules,packageDescriptors,diagnostics};
}
