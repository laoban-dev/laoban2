import {isDocumentObject} from '@laoban/config-discovery';
import type {DocumentObject} from '@laoban/config-discovery';
import {nonBlank} from '@laoban/module-discovery';
import {parentReferenceState,resolvedReference} from './migration-evidence';
import type {MigrationDiagnostic,MigrationReference} from './migration-evidence';
import {resolvedState} from './migration-source-access';
import type {AcquiredFile,migrationSourceAccess} from './migration-source-access';
import {validateLegacyConfig} from './migration-document-validation';

export interface LegacyRegistration {readonly base:string;readonly reference:string}
export type LegacyRegistrations=ReadonlyMap<string,LegacyRegistration>;
type Source=ReturnType<typeof migrationSourceAccess>;
const parentsOf=(doc:DocumentObject)=>Array.isArray(doc.parents)?doc.parents.filter(nonBlank):[];

/** Parsed but invalid configurations still contribute the readable declarations. */
function declarations(doc:DocumentObject,from:string,base:string){
    const scripts=isDocumentObject(doc.scripts)?Object.keys(doc.scripts).sort().map(name=>({name,from})):[];
    const templates=isDocumentObject(doc.templates)?Object.entries(doc.templates):[];
    const registrations=templates.flatMap(([name,reference])=>nonBlank(reference)?[[name,{base,reference}] as const]:[]);
    const diagnostics:MigrationDiagnostic[]=templates.filter(([,ref])=>!nonBlank(ref)).map(([name])=>({
        severity:'error',code:'invalid-template-reference',path:from,message:'Expected template path for '+name
    }));
    return {scripts,registrations,diagnostics};
}

/** Depth-first, in declaration order: ancestors register first and descendants
 * overwrite names. A repeated edge is reported even if its declarations have
 * already been visited. Root acquisition findings belong to the caller. */
export async function discoverLegacyProject(source:Source,legacyPath:string,legacy:AcquiredFile){
    const parents:MigrationReference[]=[],scripts:{name:string;from:string}[]=[],diagnostics:MigrationDiagnostic[]=[];
    const registrations=new Map<string,LegacyRegistration>(),visited=new Set<string>(),active=new Set<string>();
    const add=(severity:MigrationDiagnostic['severity'],code:string,path:string,message:string)=>
        diagnostics.push({severity,code,path:source.label(path),message});
    async function visitParent(path:string,ref:string):Promise<MigrationReference['state']>{
        const target=source.legacyTarget(source.parentDirectory(path),ref);
        if(target===undefined){
            add('warning','unresolved-legacy-parent',path,'Not resolved by offline migration inventory: '+ref);
            return 'unresolved';
        }
        if(active.has(target)){
            add('error','legacy-parent-cycle',path,'Configuration parent cycle: '+ref);
            return 'invalid';
        }
        const parent=await source.document(target,d=>validateLegacyConfig(source.label(target),d));
        diagnostics.push(...parent.diagnostics);
        const state=parentReferenceState(parent.file.state,resolvedState(target));
        if(state==='missing')add('error','missing-legacy-parent',path,'Missing configuration parent: '+ref);
        await visit(target,parent);
        return state;
    }
    async function visit(path:string,acquired:AcquiredFile):Promise<void>{
        if(visited.has(path))return;
        visited.add(path);active.add(path);
        const doc=acquired.document;
        if(doc){
            for(const reference of parentsOf(doc)){
                const state=await visitParent(path,reference);
                parents.push({from:source.label(path),reference,state});
            }
            const found=declarations(doc,source.label(path),source.parentDirectory(path));
            scripts.push(...found.scripts);
            for(const [name,registration] of found.registrations)registrations.set(name,registration);
            diagnostics.push(...found.diagnostics);
        }
        active.delete(path);
    }
    await visit(legacyPath,legacy);
    return {parents,scripts,registrations,diagnostics,parentsUnresolved:parents.some(p=>!resolvedReference(p.state))};
}
