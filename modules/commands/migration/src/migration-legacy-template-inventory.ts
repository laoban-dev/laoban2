import type {DocumentObject,DocumentValue} from '@laoban/config-discovery';
import {nonBlank} from '@laoban/module-discovery';
import {inspectedReferenceState,resolvedReference} from './migration-evidence';
import type {MigrationDiagnostic,MigrationFile,MigrationReference,MigrationTemplate,MigrationTemplateReference} from './migration-evidence';
import {bundled,resolvedState} from './migration-source-access';
import type {migrationSourceAccess} from './migration-source-access';
import type {LegacyRegistrations} from './migration-legacy-project-inventory';
import {templateParents,templateParent,templateEntries,templateFile} from './migration-legacy-template-rules';
import type {TemplateEntry} from './migration-legacy-template-rules';

type Source=ReturnType<typeof migrationSourceAccess>;
type CheckedTemplate=Omit<MigrationTemplate,'name'>;
type ReferenceResult={path?:string;state:MigrationReference['state']};
const compare=(a:string,b:string)=>a<b?-1:a>b?1:0;

/** Conventional folders are only consulted when the root is invalid or the
 * registry empty. Preserve the listing order for orphan findings. */
async function discoverRegistrations(source:Source,folder:string,legacy:MigrationFile,initial:LegacyRegistrations){
    const registrations=new Map(initial),diagnostics:MigrationDiagnostic[]=[];
    if(legacy.state==='valid'&&registrations.size)return {registrations,diagnostics};
    try{
        if(await source.ordinary(folder)==='directory')for(const entry of await source.list(folder)){
            if(entry.kind!=='directory'||registrations.has(entry.name))continue;
            const path=source.childPath(folder,entry.name);
            if(await source.ordinary(source.childPath(path,'.template.json'))!==undefined){
                registrations.set(entry.name,{base:folder,reference:entry.name});
                diagnostics.push({severity:'warning',code:'unregistered-legacy-template',path:source.label(path),
                    message:'Legacy template descriptor found without a resolved registration'});
            }
        }
    }catch(e){diagnostics.push({severity:'error',code:'scan-failed',path:source.label(folder),message:String(e)});}
    return {registrations,diagnostics};
}

/** Read-only inventory. This traversal intentionally does not apply V1 deletes
 * or merge rules. Reuse acquired template evidence only inside this scan. */
interface Traversal {
    readonly source:Source;readonly root:string;readonly diagnostics:MigrationDiagnostic[];
    readonly references:MigrationTemplateReference[];readonly excluded:Set<string>;
    readonly checked:Map<string,CheckedTemplate>;readonly active:Set<string>;
}
function add(t:Traversal,severity:MigrationDiagnostic['severity'],code:string,path:string,message:string){
    t.diagnostics.push({severity,code,path:t.source.label(path),message});
}
function collect(t:Traversal,findings:readonly MigrationDiagnostic[]){
    t.diagnostics.push(...findings);
    return !findings.some(d=>d.severity==='error');
}
async function checkReference(t:Traversal,from:string,base:string,reference:string,kind:MigrationTemplateReference['kind'],
    expected:'file'|'directory'='file'):Promise<ReferenceResult>{
    const {source}=t;
    const path=source.legacyTarget(base,reference);
    let state:MigrationReference['state']='unresolved';
    if(path!==undefined){
        try{state=inspectedReferenceState(resolvedState(path),await source.ordinary(path),expected);}
        catch(e){state='invalid';add(t,'error','invalid-legacy-reference',from,String(e));}
    }
    t.references.push({from:source.label(from),reference,kind,state});
    return {state,...(path===undefined?{}:{path})};
}
async function checkParent(t:Traversal,descriptor:string,path:string,item:DocumentValue|undefined):Promise<boolean>{
    const {source}=t;
    const parent=templateParent(source.label(descriptor),item);
    const valid=collect(t,parent.diagnostics);
    if(parent.reference===undefined)return false;
    const ref=await checkReference(t,descriptor,path,parent.reference,'parent','directory');
    if(!resolvedReference(ref.state)||ref.path===undefined){
        add(t,'error','unresolved-legacy-template-parent',descriptor,'Cannot resolve template parent: '+parent.reference);
        return false;
    }
    return (await checkTemplate(t,ref.path)).state==='valid'&&valid;
}
async function checkSource(t:Traversal,descriptor:string,path:string,requested:DocumentValue|undefined,explicit:boolean,sources:string[]):Promise<boolean>{
    const {source}=t;
    if(!nonBlank(requested)){
        add(t,'error','invalid-legacy-template',descriptor,'Expected non-empty source');return false;
    }
    sources.push(requested);
    const candidate=source.legacyTarget(path,requested);
    if(candidate===undefined||(!bundled(candidate)&&!source.within(path,candidate)&&explicit)){
        t.references.push({from:source.label(descriptor),reference:requested,kind:'source',state:'unresolved'});
        add(t,'warning','unresolved-template-source',descriptor,'External or unsafe source: '+requested);
        return false;
    }
    const ref=await checkReference(t,descriptor,path,requested,'source');
    if(resolvedReference(ref.state))return true;
    add(t,'error','missing-template-source',ref.path??descriptor,'Expected template source: '+requested);
    return false;
}
async function checkFile(t:Traversal,descriptor:string,path:string,doc:DocumentObject,entry:TemplateEntry,sources:string[]):Promise<boolean>{
    const {source}=t;
    const file=templateFile(source.label(descriptor),doc,entry);
    let valid=collect(t,file.diagnostics);
    if(file.kind==='skip')return valid;
    if(file.postProcessorInput!==undefined){
        const input=await checkReference(t,descriptor,path,file.postProcessorInput,'post-processor');
        if(!resolvedReference(input.state))add(t,'warning','unresolved-post-processor-input',descriptor,'Missing, invalid or external input: '+file.postProcessorInput);
    }
    for(const requested of file.requested)valid=(await checkSource(t,descriptor,path,requested,file.explicit,sources))&&valid;
    return valid;
}
async function inspectDeclaration(t:Traversal,descriptor:string,path:string,doc:DocumentObject,sources:string[]):Promise<boolean>{
    let valid=true;
    for(const parent of templateParents(doc))valid=(await checkParent(t,descriptor,path,parent))&&valid;
    const {entries,diagnostics:findings}=templateEntries(t.source.label(descriptor),doc);
    valid=collect(t,findings)&&valid;
    for(const entry of entries)valid=(await checkFile(t,descriptor,path,doc,entry,sources))&&valid;
    return valid;
}
async function checkTemplate(t:Traversal,path:string):Promise<CheckedTemplate>{
    const {source}=t;
    const descriptor=source.childPath(path,'.template.json'),cached=t.checked.get(path);
    if(cached)return cached;
    if(t.active.has(path)){
        add(t,'error','legacy-template-parent-cycle',descriptor,'Template inheritance cycle');
        return {path:source.label(descriptor),state:'invalid',sources:[]};
    }
    t.active.add(path);
    if(!bundled(path)&&path!==t.root)t.excluded.add(path);
    const entry=await source.document(descriptor);
    collect(t,entry.diagnostics);
    if(entry.file.state==='missing')add(t,'error','missing-legacy-template',descriptor,'Missing legacy template descriptor');
    const sources:string[]=[];
    const validDeclaration=entry.document?await inspectDeclaration(t,descriptor,path,entry.document,sources):true;
    const result:CheckedTemplate={path:source.label(descriptor),state:entry.file.state==='valid'&&validDeclaration?'valid':'invalid',sources};
    t.active.delete(path);t.checked.set(path,result);
    return result;
}
async function registeredTemplate(t:Traversal,name:string,base:string,reference:string):Promise<MigrationTemplate>{
    const {source}=t;
    const path=source.legacyTarget(base,reference);
    if(path!==undefined)return {name,...await checkTemplate(t,path)};
    add(t,'warning','unresolved-legacy-template',base,'Not resolved by offline migration inventory: '+reference);
    return {name,path:reference,state:'unresolved',sources:[]};
}

export async function discoverLegacyTemplates(source:Source,root:string,legacy:MigrationFile,initial:LegacyRegistrations){
    const {registrations,diagnostics}=await discoverRegistrations(source,source.childPath(root,'templates'),legacy,initial);
    const traversal:Traversal={source,root,diagnostics,references:[],excluded:new Set(),checked:new Map(),active:new Set()};
    const templates:MigrationTemplate[]=[];
    for(const [name,{base,reference}] of [...registrations].sort(([a],[b])=>compare(a,b)))
        templates.push(await registeredTemplate(traversal,name,base,reference));
    return {templates,registrations,diagnostics,references:traversal.references,excluded:traversal.excluded};
}
