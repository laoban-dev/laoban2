import {isDocumentObject} from '@laoban/config-discovery';
import type {DocumentObject,DocumentValue} from '@laoban/config-discovery';
import {compareText,nonBlank} from '@laoban/module-discovery';
import type {LoadedWorkspace,ProjectContext} from '@laoban/module-discovery';
import type {TemplateDefinition,TemplateFile} from '@laoban/template-config';
import {isErrors} from '@laoban/errors';
import {migrationFindings} from './migration-evidence';
import type {MigrationDiagnostic,MigrationTemplate} from './migration-evidence';
import type {AcquiredFile,MigrationPaths,migrationSourceAccess} from './migration-source-access';
import type {LoadWorkspace} from './index';

type Source=ReturnType<typeof migrationSourceAccess>;
type Declaration={kind:'folder';folder:string}|{kind:'map';registrations:DocumentObject}|{kind:'absent'}|{kind:'invalid'};

export function currentCatalogueDeclaration(paths:MigrationPaths,currentPath:string,registrations:DocumentValue|undefined):Declaration{
    if(typeof registrations==='string')return {kind:'folder',folder:paths.resolve(paths.dirname(currentPath),registrations)};
    if(isDocumentObject(registrations))return {kind:'map',registrations};
    return {kind:registrations===undefined?'absent':'invalid'};
}

export function currentCatalogueExclusion(source:Source,root:string,declaration:Declaration):string[]{
    return declaration.kind==='folder'&&declaration.folder!==root&&source.within(root,declaration.folder)?[declaration.folder]:[];
}

interface Findings {
    readonly templates:MigrationTemplate[];
    readonly diagnostics:MigrationDiagnostic[];
}
function add(source:Source,found:Findings,severity:MigrationDiagnostic['severity'],code:string,path:string,message:string){
    found.diagnostics.push({severity,code,path:source.label(path),message});
}
function pendingTemplate(name:string,path:string,acquired:AcquiredFile|undefined,missingInvalid:boolean):MigrationTemplate{
    const state=acquired?.file.state;
    return {name,path,state:state===undefined||state==='invalid'||(missingInvalid&&state==='missing')?'invalid':'unresolved',sources:[]};
}

async function readDescriptor(source:Source,found:Findings,path:string){
    const d=await source.document(path);
    found.diagnostics.push(...d.diagnostics);
    return d;
}

/** Folder discovery preserves the original distinction: missing descriptors
 * are unresolved candidates, whereas an explicitly registered missing file is invalid. */
async function scanFolder(source:Source,found:Findings,folder:string,orphan:boolean){
    try{
        if(await source.ordinary(folder)!=='directory'){
            if(!orphan)add(source,found,'error','missing-current-catalogue',folder,'Expected template catalogue directory');
            return;
        }
        for(const entry of [...await source.list(folder)].sort((a,b)=>compareText(a.name,b.name))){
            if(entry.kind==='file'||(orphan&&entry.kind!=='directory'))continue;
            const path=source.childPath(source.childPath(folder,entry.name),'template.yaml');
            const d=entry.kind==='directory'?await readDescriptor(source,found,path):undefined;
            if(!d)add(source,found,'error','invalid-current-template',path,'Expected ordinary template directory');
            found.templates.push(pendingTemplate(entry.name,source.label(path),d,false));
            if(orphan)add(source,found,'warning','unregistered-current-template',source.parentDirectory(path),'Template directory found without a readable registration');
        }
    }catch(e){add(source,found,'error',orphan?'scan-failed':'invalid-current-catalogue',folder,String(e));}
}

async function scanMap(source:Source,paths:MigrationPaths,found:Findings,currentPath:string,registrations:DocumentObject){
    for(const [name,path] of Object.entries(registrations)){
        if(!nonBlank(path)){
            add(source,found,'error','invalid-current-template',currentPath,'Invalid template registration: '+name);
            continue;
        }
        const descriptor=paths.resolve(paths.dirname(currentPath),path);
        const d=await readDescriptor(source,found,descriptor);
        if(d.file.state==='missing')add(source,found,'error','missing-current-template',descriptor,'Missing template descriptor');
        found.templates.push(pendingTemplate(name,source.label(descriptor),d,true));
    }
}

async function declaredCatalogue(source:Source,paths:MigrationPaths,root:string,currentPath:string,current:AcquiredFile,declaration:Declaration):Promise<Findings>{
    const found:Findings={templates:[],diagnostics:[]};
    if(declaration.kind==='folder')await scanFolder(source,found,declaration.folder,false);
    if(declaration.kind==='map')await scanMap(source,paths,found,currentPath,declaration.registrations);
    if(declaration.kind==='invalid')add(source,found,'error','invalid-current-catalogue',currentPath,'templates must be a folder or name-to-file object');
    if(declaration.kind==='absent'&&current.file.state!=='valid')
        for(const name of ['templates','templates2'])await scanFolder(source,found,paths.join(root,'.laoban',name),true);
    return found;
}

function definitions(p:ProjectContext){
    const catalogues=[{prefix:'',catalogue:p.templates},...[...(p.templateOverrides??[])].map(([folder,catalogue])=>({prefix:folder+'/',catalogue}))];
    return catalogues.flatMap(({prefix,catalogue})=>[...(catalogue?.definitions??[])].map(([name,definition])=>({name,prefix,definition})));
}

async function inspectSource(source:Source,found:Findings,root:string,name:string,declaration:string,file:TemplateFile):Promise<boolean>{
    try{
        if(!source.within(root,file.source)){
            add(source,found,'warning','external-current-template-source',declaration,'Source outside project: '+source.label(file.source));
            return true;
        }
        if(await source.ordinary(file.source)==='file')return true;
        add(source,found,'error','missing-current-template-source',file.source,'Expected template source for '+name);
    }catch(e){add(source,found,'error','missing-current-template-source',file.source,String(e));}
    return false;
}

async function resolvedTemplate(source:Source,found:Findings,root:string,name:string,prefix:string,d:TemplateDefinition):Promise<MigrationTemplate>{
    const files=[...d.files,...d.initialise.flatMap(g=>g.files)];
    let valid=true;
    for(const file of files)valid=(await inspectSource(source,found,root,name,d.declaration,file))&&valid;
    return {name:prefix+name,path:source.label(d.declaration),state:valid?'valid':'invalid',sources:files.map(f=>f.sourcePath)};
}

/** Keep declaration evidence on load failure; on success the real workspace
 * loader supplies the inherited and override catalogues. No resources read. */
export async function discoverCurrentCatalogue(source:Source,paths:MigrationPaths,root:string,currentPath:string,
    current:AcquiredFile,declaration:Declaration,loadWorkspace:LoadWorkspace){
    const found=await declaredCatalogue(source,paths,root,currentPath,current,declaration);
    let loadedWorkspace:LoadedWorkspace|undefined;
    if(current.file.state==='valid'){
        try{
            const loaded=await loadWorkspace(root);
            found.diagnostics.push(...migrationFindings('current-workspace-validation',source.label(currentPath),loaded));
            if(!isErrors(loaded)){
                loadedWorkspace=loaded.value;
                found.templates.splice(0);
                for(const project of loadedWorkspace.projects)for(const {name,prefix,definition} of definitions(project))
                    found.templates.push(await resolvedTemplate(source,found,root,name,prefix,definition));
                found.templates.sort((a,b)=>compareText(a.name,b.name));
            }
        }catch(e){add(source,found,'error','current-workspace-validation',currentPath,String(e));}
    }
    return {...found,loadedWorkspace,currentComplete:loadedWorkspace!==undefined};
}
