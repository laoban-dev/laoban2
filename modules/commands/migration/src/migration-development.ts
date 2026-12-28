import {decodeDocument,editDocumentFields,isDocumentObject} from '@laoban/config-discovery';
import type {DocumentObject} from '@laoban/config-discovery';
import {nonBlank,parseProject} from '@laoban/module-discovery';
import {valueOrThrow} from '@laoban/errors';
import type {ExecutionContext} from '@laoban/observability';
import {findMigrationRoot} from './migration-source-access';
import {sameObservation,sameDocument} from './migration-convert';
import type {MigrationConvertOptions,MigrationObservation} from './migration-convert';
import {proposedProjectFiles} from './migration-proposed-files';
import type {MigrationCommandServices} from './index';
import {inspectDevelopment,developmentConfig as config,developmentResources as resources} from './migration-development-evidence';

interface PlannedFile {readonly path:string;readonly before:MigrationObservation;readonly bytes:Uint8Array;readonly action:'create'|'replace'|'unchanged'}

/** Can also repair an already migrated workspace without reconverting its templates. */
export async function migrationDevelopment(context:ExecutionContext,services:MigrationCommandServices,options:MigrationConvertOptions){
    const {configFiles:files,migrationPaths:paths,formats}=services;
    const root=valueOrThrow(await findMigrationRoot(files,paths,options.directory??services.cwd()));
    if(!services.migrationAccess||!services.migrationWorkflowSource)throw Error('Development migration services are unavailable');
    const access=services.migrationAccess(root);
    const observations=new Map<string,MigrationObservation>();
    const observe=async(path:string)=>{
        const before=await access.observe('.',path);
        observations.set(path,before);
        return before;
    };
    const read=(path:string,before:MigrationObservation):DocumentObject|undefined=>{
        if(before.kind==='missing')return undefined;
        if(before.kind!=='file')throw Error(path+': expected an ordinary file');
        const doc=valueOrThrow(decodeDocument(files.paths,path,before.bytes,formats));
        if(!isDocumentObject(doc))throw Error(path+': expected object');
        return doc;
    };
    const before=await observe(config),current=read(config,before);
    if(!current||before.kind!=='file')throw Error('Convert the project configuration before development migration');
    valueOrThrow(parseProject(files.paths,root,current));
    let name:string|undefined=nonBlank(current.name)?current.name:undefined;
    let bytes=before.bytes;
    if(!nonBlank(name)){
        const legacy=read('laoban.json',await observe('laoban.json'));
        const manifest=nonBlank(legacy?.name)?undefined:read('package.json',await observe('package.json'));
        name=[legacy?.name,manifest?.name,files.paths.basename(root)].find(nonBlank);
        if(!nonBlank(name))throw Error('Cannot determine explicit project name');
        if(!access.replace)throw Error('Project name repair requires guarded replacement support');
        bytes=valueOrThrow(editDocumentFields(files.paths,config,before.bytes,[{path:['name'],value:name}],formats));
        if(!sameDocument(valueOrThrow(decodeDocument(files.paths,config,bytes,formats)),{...current,name}))throw Error('Project name repair changed unrelated configuration');
    }
    if(!nonBlank(name))throw Error('Cannot determine explicit project name');
    const plan:PlannedFile[]=[];
    const observedResources=await Promise.all(resources.map(async path=>({path,before:await observe(path)})));
    const bundled=observedResources.some(r=>r.before.kind==='missing')?valueOrThrow(await services.migrationWorkflowSource()):[];
    for(const {path,before} of observedResources){
        if(before.kind==='directory')throw Error(path+': expected an ordinary file');
        if(before.kind==='file'){plan.push({path,before,bytes:before.bytes,action:'unchanged'});continue;}
        // The generic demo already supplies the correct task prompt and delivery contract.
        const entries=bundled.filter(f=>f.path===path);
        if(entries.length!==1)throw Error('Missing or duplicate standard development resource: '+path);
        plan.push({path,before,bytes:entries[0]!.bytes,action:'create'});
    }
    plan.push({path:config,before,bytes,action:nonBlank(current.name)?'unchanged':'replace'});
    const proposed=proposedProjectFiles(files,paths,root,plan.map(p=>({path:p.path,bytes:p.bytes})));
    const readiness=await inspectDevelopment(proposed,root,formats,name);
    if(readiness.missing.length||readiness.errors.length)throw Error([...readiness.missing,...readiness.errors].join('\n'));
    if(!options.dryRun){
        for(const [path,observed] of observations)
            if(!sameObservation(observed,await access.observe('.',path)))throw Error('Development migration target or source changed: '+path);
        for(const p of plan){
            if(p.action==='create')await access.create('.',p.path,p.bytes);
            else if(p.action==='replace'&&p.before.kind==='file')await access.replace!('.',p.path,p.bytes,p.before);
        }
    }
    const result={root,dryRun:!!options.dryRun,name,files:plan.map(({path,action})=>({target:path,action}))};
    context.output(options.json?JSON.stringify(result)+'\n':['Development migration'+(options.dryRun?' (dry run)':'')+': '+root,
        'Project: '+name,...result.files.map(f=>'  '+f.action+' '+f.target)].join('\n')+'\n');
    return result;
}
