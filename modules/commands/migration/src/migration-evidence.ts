import type {ErrorsOr} from '@laoban/errors';
import {isErrors} from '@laoban/errors';
import type {MigrationReadiness} from './migration-readiness';

export type MigrationState = 'absent'|'legacy-only'|'new-only'|'both'|'invalid'|'conflict';
export interface MigrationDiagnostic {
    readonly severity:'error'|'warning';
    readonly code:string;
    readonly path:string;
    readonly message:string;
    readonly module?:string;
    readonly dependency?:string;
    readonly dependencyField?:string;
    readonly source?:string;
    readonly sourceKind?:string;
}
export interface MigrationFile {
    readonly path:string;
    readonly state:'missing'|'valid'|'invalid';
    readonly name?:string;
    readonly template?:string;
    readonly version?:string;
}
export interface MigrationPair {
    readonly legacy:MigrationFile;
    readonly current:MigrationFile;
    readonly state:MigrationState;
}
export interface MigrationModule extends MigrationPair {readonly directory:string}
export interface MigrationTemplate {
    readonly name:string;
    readonly path:string;
    readonly state:'valid'|'invalid'|'unresolved';
    readonly sources:readonly string[];
}
export interface MigrationReference {
    readonly from:string;
    readonly reference:string;
    readonly state:'local'|'bundled'|'unresolved'|'missing'|'invalid';
}
export interface MigrationTemplateReference extends MigrationReference {readonly kind:'parent'|'post-processor'|'source'}
export interface MigrationCounts {
    readonly legacy:number;
    readonly current:number;
    readonly both:number;
    readonly legacyOnly:number;
    readonly newOnly:number;
    readonly invalid:number;
    readonly conflict:number;
}
export type RootFileManagement='managed'|'unmanaged'|'unknown';
export interface MigrationInventory {
    readonly root:string;
    readonly status:'not-started'|'in-progress'|'new-only'|'partial';
    readonly readiness:MigrationReadiness;
    readonly legacyCleanup:'pending'|'not-detected';
    readonly project:MigrationPair;
    readonly version:MigrationPair;
    readonly modules:readonly MigrationModule[];
    readonly templates:{readonly legacy:readonly MigrationTemplate[];readonly current:readonly MigrationTemplate[];readonly currentComplete:boolean};
    readonly packageManager?:{
        readonly declared?:string;
        readonly manifest:MigrationFile['state'];
        readonly workspace:MigrationFile['state'];
        readonly lockfiles:readonly string[];
        readonly rootTemplate?:string;
        readonly rootFiles:{readonly manifest:RootFileManagement;readonly workspace:RootFileManagement};
    };
    readonly legacyParents:readonly MigrationReference[];
    readonly legacyTemplateReferences:readonly MigrationTemplateReference[];
    readonly legacyScripts:readonly {readonly name:string;readonly from:string}[];
    readonly diagnostics:readonly MigrationDiagnostic[];
    readonly summary:{readonly project:MigrationCounts;readonly version:MigrationCounts;readonly modules:MigrationCounts;
        readonly templates:{readonly legacy:number;readonly current:number};readonly errors:number;readonly warnings:number};
}

export const present=(f:MigrationFile)=>f.state!=='missing';

interface PairEvidence {readonly legacy:MigrationFile;readonly current:MigrationFile;readonly conflict:boolean}
const pairRules:readonly {matches:(e:PairEvidence)=>boolean;state:MigrationState}[]=[
    {matches:e=>e.legacy.state==='invalid'||e.current.state==='invalid',state:'invalid'},
    {matches:e=>e.conflict,state:'conflict'},
    {matches:e=>present(e.legacy)&&present(e.current),state:'both'},
    {matches:e=>present(e.legacy),state:'legacy-only'},
    {matches:e=>present(e.current),state:'new-only'}
];
export function migrationPair(legacy:MigrationFile,current:MigrationFile,conflict=false):MigrationPair {
    return {legacy,current,state:pairRules.find(r=>r.matches({legacy,current,conflict}))?.state??'absent'};
}
export function migrationCounts(pairs:readonly MigrationPair[]):MigrationCounts {
    return {legacy:pairs.filter(p=>present(p.legacy)).length,current:pairs.filter(p=>present(p.current)).length,
        both:pairs.filter(p=>p.state==='both').length,legacyOnly:pairs.filter(p=>p.state==='legacy-only').length,
        newOnly:pairs.filter(p=>p.state==='new-only').length,invalid:pairs.filter(p=>p.state==='invalid').length,
        conflict:pairs.filter(p=>p.state==='conflict').length};
}

interface StatusEvidence {
    readonly legacy:MigrationFile;readonly current:MigrationFile;
    readonly anyOld:boolean;readonly anyNew:boolean;
}
const statusRules:readonly {matches:(e:StatusEvidence)=>boolean;state:MigrationInventory['status']}[]=[
    {matches:e=>!present(e.legacy)&&e.anyOld||!present(e.current)&&e.anyNew,state:'partial'},
    {matches:e=>e.anyOld&&e.anyNew,state:'in-progress'},
    {matches:e=>e.anyOld,state:'not-started'},
    {matches:e=>e.anyNew,state:'new-only'}
];
export const migrationStatus=(e:StatusEvidence):MigrationInventory['status']=>
    statusRules.find(r=>r.matches(e))?.state??'partial';

type ResolvedReference='local'|'bundled';
export const resolvedReference=(state:MigrationReference['state'])=>state==='local'||state==='bundled';
export const parentReferenceState=(state:MigrationFile['state'],resolved:ResolvedReference):MigrationReference['state']=>
    state==='valid'?resolved:state;
export const inspectedReferenceState=(resolved:ResolvedReference,actual:string|undefined,expected:'file'|'directory'):MigrationReference['state']=>
    actual===expected?resolved:actual===undefined?'missing':'invalid';

interface RootFileEvidence {
    readonly currentState:MigrationFile['state'];
    readonly workspaceLoaded:boolean;
    readonly contextInvalid:boolean;
    readonly files?:readonly {readonly target:string;readonly ownership:string}[] | undefined;
}
export function rootFileManagement(e:RootFileEvidence,target:string):RootFileManagement {
    if(e.currentState==='invalid'||e.currentState==='valid'&&!e.workspaceLoaded||e.contextInvalid)return 'unknown';
    const managed=e.files?.filter(f=>f.ownership==='managed')??[];
    if(managed.some(f=>f.target===target))return 'managed';
    return managed.some(f=>f.target.includes('${'))?'unknown':'unmanaged';
}

/** Keep each check's errors before its warnings and preserve check order. */
export function migrationFindings(code:string,path:string,result:ErrorsOr<unknown>):MigrationDiagnostic[]{
    return [
        ...(isErrors(result)?result.errors.map(message=>({severity:'error' as const,code,path,message})):[]),
        ...(result.warnings??[]).map(message=>({severity:'warning' as const,code,path,message}))
    ];
}
