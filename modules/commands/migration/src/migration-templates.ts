import {decodeDocument,encodeDocument,isDocumentObject} from '@laoban/config-discovery';
import {valueOrThrow} from '@laoban/errors';
import {portablePath,parseTemplate,resolveTemplates} from '@laoban/template-config';
import type {TemplateDefinition} from '@laoban/template-config';
import type {ExecutionContext} from '@laoban/observability';
import {reportOutcome} from '@laoban/command-support';
import {discoverMigration,findMigrationRoot} from './migration-inventory';
import type {MigrationCommandServices} from './index';
import type {MigrationConvertOptions} from './migration-convert';
import {migrationCatalogue} from './migration-catalogue';
import {sameObservation} from './migration-convert';
import {parentOf,selectTemplateInheritance,validateTemplateOutputPaths,templateWriteAction} from './migration-template-conversion-rules';
import type {PlannedTemplateFile} from './migration-template-conversion-rules';
import {templateSourceReader,effectiveTemplateLoader} from './migration-template-source';
import {planTemplateOutput} from './migration-template-rendering';
export {migrateTemplateText} from './migration-template-rendering';

export async function migrationTemplates(context:ExecutionContext,services:MigrationCommandServices,options:MigrationConvertOptions){
    const report=<T>(r:import('@laoban/errors').ErrorsOr<T>)=>reportOutcome(r,services.error);
    const paths=services.migrationPaths,files=services.configFiles,formats=services.formats;
    const root=report(await findMigrationRoot(files,paths,options.directory??services.cwd()));
    const inventory=await discoverMigration(files,paths,formats,root,services.loadWorkspace,services.executors?.syntax,services.legacyResources);
    if(inventory.project.legacy.state!=='valid')throw Error('Template conversion requires a valid legacy laoban.json');
    if(inventory.legacyParents.some(p=>p.state!=='local'&&p.state!=='bundled'))
        throw Error('Cannot establish complete legacy template registrations: unresolved project parent (see migration status --full)');
    if(!services.migrationAccess)throw Error('Migration write access is unavailable');
    const access=services.migrationAccess(root),inspect=files.inspectEntry??files.inspect;
    const catalogue=await migrationCatalogue(root,services);
    const cataloguePath='.laoban/'+catalogue;
    const warnings=new Set<string>(),problems:string[]=[];
    const source=templateSourceReader(files,paths,root,services.legacyResources);
    const {load,cached}=effectiveTemplateLoader(source,files.paths,formats,warnings);
    const {read}=source;
    const rootPackage=await inspect(paths.join(root,'package.json'))==='file'
        ?valueOrThrow(decodeDocument(files.paths,'package.json',await read('package.json'),formats)):{};
    const compilerPackage=isDocumentObject(rootPackage)?rootPackage:{};
    const definitions=new Map<string,TemplateDefinition>(),planned:PlannedTemplateFile[]=[];
    const registered=new Map(inventory.templates.legacy.map(t=>[t.path,t.name]));
    const templates=inventory.templates.legacy;
    for(const entry of templates){
        try{
            const name=valueOrThrow(portablePath(entry.name,true));if(name.includes('/'))throw Error('Template name must be a single directory');
            if(entry.state!=='valid'){
                const base=parentOf(entry.path);
                const findings=inventory.diagnostics.filter(d=>d.path===entry.path||d.path.startsWith(base+'/')).map(d=>d.path+': '+d.message);
                throw Error('Invalid or unresolved legacy template: '+entry.path+' (see migration status --full)'+(findings.length?'\n  '+findings.join('\n  '):''));
            }
            const legacy=await load(entry.path),folder=cataloguePath+'/'+name;
            const {parent,selected}=selectTemplateInheritance(legacy,cached,registered);
            if(legacy.parents.length&&!parent)warnings.add(entry.path+': flattened legacy inheritance to preserve file selection and merge order');
            const output=await planTemplateOutput({paths:files.paths,formats,read,compilerPackage},{name,folder,legacy,parent,selected});
            const doc=output.document;
            planned.push(...output.planned);
            const descriptor=folder+'/template.yaml';
            definitions.set(name,valueOrThrow(parseTemplate(files.paths,name,descriptor,doc,formats)));
            planned.push({target:descriptor,bytes:valueOrThrow(encodeDocument(files.paths,descriptor,doc,formats))});
        }catch(e){problems.push(entry.name+': '+String(e));}
    }
    if(problems.length)throw Error(problems.join('\n'));
    valueOrThrow(resolveTemplates(definitions));
    const seen=validateTemplateOutputPaths(planned);
    // Folder catalogues implicitly copy unlisted files: reject unplanned files
    // in an existing converted template, rather than accidentally managing them.
    async function checkExtras(path:string):Promise<void>{
        const absolute=paths.join(root,...path.split('/')),kind=await inspect(absolute);
        if(kind===undefined)return;
        if(kind!=='directory')throw Error('Expected ordinary template directory: '+path);
        for(const e of await files.readDirectoryEntries!(absolute)){
            const child=path+'/'+e.name;
            if(e.kind==='directory')await checkExtras(child);
            else if(e.kind!=='file'||!seen.has(child.toLowerCase()))throw Error('Unexpected existing template entry: '+child);
        }
    }
    // Observe each planned target before inspecting existing contents, so an
    // aliased ancestor cannot be followed by the directory check.
    const plan=[];
    for(const p of planned){
        const before=await access.observe('.',p.target);
        plan.push({...p,before,action:templateWriteAction(p,before,!!access.replace)});
    }
    for(const entry of templates)await checkExtras(cataloguePath+'/'+entry.name);
    if(!options.dryRun){
        await source.verifyUnchanged();
        for(const p of plan){
            const before=await access.observe('.',p.target);
            if(!sameObservation(before,p.before))
                throw Error('Template target changed: '+p.target);
        }
        for(const p of plan){
            if(p.action==='create')await access.create('.',p.target,p.bytes);
            if(p.action==='replace'&&p.before.kind==='file')await access.replace!('.',p.target,p.bytes,p.before);
        }
    }
    const result={root:inventory.root,dryRun:!!options.dryRun,templates:templates.map(t=>t.name),files:plan.map(({target,action})=>({target,action})),warnings:[...warnings]};
    const text=options.json?JSON.stringify(result)+'\n':
        'Template migration'+(options.dryRun?' (dry run)':'')+': '+inventory.root+'\n'+
        'Templates: '+result.templates.length+'; files: '+plan.filter(p=>p.action==='create').length+(options.dryRun?' to create':' created')+', '+plan.filter(p=>p.action==='unchanged').length+' unchanged'+(plan.some(p=>p.action==='replace')?', '+plan.filter(p=>p.action==='replace').length+' repaired':'')+'\n'+
        (options.full?result.files.map(p=>'  '+p.action+' '+p.target+'\n').join(''):'')+
        result.warnings.map(w=>'Warning: '+w+'\n').join('');
    context.output(text);
    return result;
}
