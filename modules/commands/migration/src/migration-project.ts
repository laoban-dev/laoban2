import {canonicaliseContribution,decodeDocument,encodeDocument} from '@laoban/config-discovery';
import type {DocumentObject} from '@laoban/config-discovery';
import {parseProject,buildModuleGraph,ownedModules} from '@laoban/module-discovery';
import {valueOrThrow} from '@laoban/errors';
import type {ErrorsOr} from '@laoban/errors';
import {parseScriptFragments,resolveScripts,standardExecutorSyntax} from '@laoban/script-config';
import {loadFolderTemplateCatalog,readTemplateBytes} from '@laoban/template-config';
import type {ExecutionContext} from '@laoban/observability';
import {reportOutcome} from '@laoban/command-support';
import {discoverMigration,findMigrationRoot} from './migration-inventory';
import {sameDocument,sameObservation} from './migration-convert';
import type {MigrationConvertOptions,MigrationObservation} from './migration-convert';
import {translateLegacyScripts} from './migration-script-translation';
import {requireDocumentObject as object,optionalDocumentObject as dictionary} from './migration-document-validation';
import type {MigrationCommandServices} from './index';
import {proposedProjectFiles} from './migration-proposed-files';
import {migrationCatalogue} from './migration-catalogue';
import {loadLegacyProjectConfiguration,verifyLegacyProjectSources} from './migration-project-source';
import {legacyProjectInputs,projectConfigurationDocument,validateProjectConversion} from './migration-project-rules';

export interface MigrationProjectOptions extends MigrationConvertOptions {
    readonly scripts?:string;
    readonly testRunner?:string;
}
export type MigrationWorkflowSource=()=>Promise<ErrorsOr<readonly {readonly path:string;readonly bytes:Uint8Array}[]>>;
const target='.laoban/laoban.yaml';
const bundlePaths=['.laoban/bundles/common.yaml','.laoban/bundles/typescript.yaml','.laoban/bundles/node-test.yaml','.laoban/bundles/jest.yaml'];
const reporter='.laoban/reporters/node-test-json.mjs';
const bytesEqual=(a:Uint8Array,b:Uint8Array)=>a.length===b.length&&a.every((v,i)=>v===b[i]);
const keys=(d:DocumentObject)=>Object.keys(d).sort();
interface ProjectFile {readonly path:string;readonly bytes:Uint8Array;readonly before:MigrationObservation}

export async function migrationProject(context:ExecutionContext,services:MigrationCommandServices,options:MigrationProjectOptions,includeFollowUp=true){
    const report=<T>(r:ErrorsOr<T>)=>reportOutcome(r,services.error);
    const {configFiles:files,migrationPaths:paths,formats}=services,syntax=services.executors?.syntax??standardExecutorSyntax;
    const root=report(await findMigrationRoot(files,paths,options.directory??services.cwd()));
    const inventory=await discoverMigration(files,paths,formats,root,services.loadWorkspace,syntax,services.legacyResources);
    validateProjectConversion(inventory);
    if(!services.migrationAccess||!services.migrationWorkflowSource||!services.loadProposedMigrationWorkspace)throw Error('Project migration services are unavailable');
    const access=services.migrationAccess(root),inspect=files.inspectEntry??files.inspect;
    const effective=await loadLegacyProjectConfiguration(files,paths,formats,root,services.legacyResources);
    const inputs=legacyProjectInputs(effective.document,options.testRunner,includeFollowUp);
    const {properties,scripts,legacyManager,runner}=inputs;
    const warnings=new Set(inputs.warnings);
    if(inventory.templates.legacy.some(t=>t.state!=='valid'))throw Error('Resolve invalid legacy templates before project configuration');
    const expected=inventory.templates.legacy.map(t=>t.name).sort();
    // A folder catalogue permits implicit definitions, but migration requires
    // the explicit descriptor created by the previous stage for every template.
    const catalogue=await migrationCatalogue(root,services),cataloguePath='.laoban/'+catalogue;
    let catalogNames:string[]=[];
    if(expected.length||await inspect(paths.join(root,'.laoban',catalogue))!==undefined){
        // Guard directory ancestors before loading the native folder catalogue.
        for(const folder of ['.laoban',cataloguePath]){
            if(await inspect(paths.join(root,...folder.split('/')))!=='directory')throw Error('Convert legacy templates first: missing or nonordinary '+folder);
        }
        const catalog=valueOrThrow(await loadFolderTemplateCatalog(files,paths.join(root,'.laoban'),catalogue,formats));
        catalogNames=[...catalog.definitions.keys()].sort();
        if(expected.some(name=>!catalog.definitions.has(name)))throw Error('Convert all legacy templates first; missing: '+expected.filter(name=>!catalog.definitions.has(name)).join(', '));
        for(const [name,def] of catalog.definitions){
            if((await access.observe('.', cataloguePath+'/'+name+'/template.yaml')).kind!=='file')throw Error('Missing converted descriptor for '+name);
            for(const f of [...def.files,...def.initialise.flatMap(g=>g.files)])valueOrThrow(await readTemplateBytes(files,f.sourceBase,f.sourcePath));
        }
    }
    for(const m of inventory.modules)if(m.current.template&&!catalogNames.includes(m.current.template))
        throw Error('No converted template '+m.current.template+' for '+m.directory);
    const bundled=report(await services.migrationWorkflowSource());
    const plan:ProjectFile[]=[];
    const reservedScripts=new Set(['admin','config','init','update','zip','clean','script','help']);
    const prepare=async(path:string,bytes:Uint8Array,document?:DocumentObject)=>{
        const before=await access.observe('.',path);
        if(before.kind==='directory'||before.kind==='file'&&!(document
            ?sameDocument(document,valueOrThrow(decodeDocument(files.paths,path,before.bytes,formats)))
            :bytesEqual(before.bytes,bytes)))throw Error('Existing project migration target differs; leaving untouched: '+path);
        plan.push({path,bytes,before});
    };
    for(const path of [...bundlePaths,reporter]){
        const entries=bundled.filter(f=>f.path===path);
        if(entries.length!==1)throw Error('Missing or duplicate standard V2 workflow resource: '+path);
        const bytes=entries[0]!.bytes;
        if(path.endsWith('.yaml')){
            const doc=object(valueOrThrow(decodeDocument(files.paths,path,bytes,formats)),path);
            valueOrThrow(canonicaliseContribution(path,doc,syntax));
            for(const name of keys(dictionary(doc.scripts,path+'.scripts')))reservedScripts.add(name);
            await prepare(path,bytes,doc);
        }else await prepare(path,bytes);
    }
    const {selected,migrated,warnings:scriptWarnings}=translateLegacyScripts(scripts,options.scripts,reservedScripts,legacyManager);
    scriptWarnings.forEach(warning=>warnings.add(warning));
    valueOrThrow(resolveScripts(syntax,valueOrThrow(parseScriptFragments(target,migrated))));
    const {document:doc,warnings:documentWarnings}=projectConfigurationDocument(inputs,catalogue,catalogNames,bundlePaths,{selected,migrated});
    documentWarnings.forEach(warning=>warnings.add(warning));
    valueOrThrow(parseProject(files.paths,root,doc));valueOrThrow(canonicaliseContribution(target,doc,syntax));
    const bytes=valueOrThrow(encodeDocument(files.paths,target,doc,formats));
    if(!sameDocument(doc,valueOrThrow(decodeDocument(files.paths,target,bytes,formats))))throw Error('Serialisation changed project configuration');
    await prepare(target,bytes,doc); // root marker is created last, after its dependencies
    const workspace=report(await services.loadProposedMigrationWorkspace(root,proposedProjectFiles(files,paths,root,plan.map(p=>({path:p.path,bytes:p.before.kind==='file'?p.before.bytes:p.bytes})))));
    const owned=workspace.projects.flatMap(p=>ownedModules(p.key,p.identity,p.modules));
    valueOrThrow(buildModuleGraph(files.paths,owned));
    const discovered=new Set(owned.map(m=>m.module.name));
    for(const m of inventory.modules)if(m.current.name&&!discovered.has(m.current.name))
        warnings.add('Converted module not included by V2 discovery: '+m.directory);
    if(owned.some(m=>m.module.language!=='typescript'))warnings.add('Non-TypeScript modules require their own V2 workflow contributions; standard migrated workflows target TypeScript.');
    if(!options.dryRun){
        await verifyLegacyProjectSources(files,paths,root,effective.localSources);
        for(const p of plan)if(!sameObservation(p.before,await access.observe('.',p.path)))throw Error('Project migration target changed: '+p.path);
        for(const p of plan)if(p.before.kind==='missing')await access.create('.',p.path,p.bytes);
    }
    const result={root:inventory.root,dryRun:!!options.dryRun,testRunner:runner,properties:keys(properties),templates:catalogNames,
        migratedScripts:[...selected].sort(),omittedScripts:keys(scripts).filter(name=>!selected.includes(name)),warnings:[...warnings],
        files:plan.map(p=>({target:p.path,action:p.before.kind==='missing'?'create':'unchanged'}))};
    const text=options.json?JSON.stringify(result)+'\n':
        'Project configuration migration'+(options.dryRun?' (dry run)':'')+': '+inventory.root+'\n'+
        'Files: '+result.files.filter(f=>f.action==='create').length+(options.dryRun?' to create':' created')+', '+result.files.filter(f=>f.action==='unchanged').length+' unchanged\n'+
        'Properties: '+result.properties.length+'; templates: '+result.templates.length+'; test runner: '+runner+'\n'+
        'Legacy scripts: '+selected.length+' migrated, '+result.omittedScripts.length+' omitted\n'+
        (options.full?result.files.map(f=>'  '+f.action+' '+f.target+'\n').join('')+
        result.properties.map(p=>'  property '+p+'\n').join('')+result.migratedScripts.map(n=>'  migrate script '+n+'\n').join('')+
        result.omittedScripts.map(n=>'  omit script '+n+'\n').join(''):'')+
        result.warnings.map(w=>'Warning: '+w+'\n').join('');
    context.output(text);
    return result;
}
