import {canonicaliseContribution,configurationReferences,decodeDocument,encodeDocument,isDocumentObject} from '@laoban/config-discovery';
import type {DocumentObject,DocumentValue,LocalFileAccess} from '@laoban/config-discovery';
import {parseProject,nonBlank,buildModuleGraph,ownedModules} from '@laoban/module-discovery';
import {valueOrThrow,errors,makeErrorFromException} from '@laoban/errors';
import type {ErrorsOr} from '@laoban/errors';
import {deepCombineTwoObject} from '@laoban/records';
import {compileTextTemplate} from '@laoban/template';
import {parseScriptFragments,resolveScripts,standardExecutorSyntax} from '@laoban/script-config';
import {portablePath,loadFolderTemplateCatalog,readTemplateBytes} from '@laoban/template-config';
import type {ExecutionContext} from '@laoban/observability';
import {reportOutcome} from '@laoban/command-support';
import {bundledTarget,discoverMigration,findMigrationRoot} from './migration-inventory';
import {sameDocument,sameObservation} from './migration-convert';
import type {MigrationConvertOptions,MigrationObservation} from './migration-convert';
import {migrateTemplateText} from './migration-templates';
import type {InspectCommandServices} from './index';
import type {MigrationPaths} from './migration-inventory';

export interface MigrationProjectOptions extends MigrationConvertOptions {
    readonly scripts?:string;
    readonly testRunner?:string;
}
export type MigrationWorkflowSource=()=>Promise<ErrorsOr<readonly {readonly path:string;readonly bytes:Uint8Array}[]>>;
const target='.laoban/laoban.yaml',prefix='@laoban@/';
const bundlePaths=['.laoban/bundles/common.yaml','.laoban/bundles/typescript.yaml','.laoban/bundles/node-test.yaml','.laoban/bundles/jest.yaml'];
const reporter='.laoban/reporters/node-test-json.mjs';
const bytesEqual=(a:Uint8Array,b:Uint8Array)=>a.length===b.length&&a.every((v,i)=>v===b[i]);
const object=(v:DocumentValue|undefined,label:string):DocumentObject=>{
    if(!isDocumentObject(v))throw Error(label+': expected object');return v;
};
const dictionary=(v:DocumentValue|undefined,label:string):DocumentObject=>v===undefined?{}:object(v,label);
const keys=(d:DocumentObject)=>Object.keys(d).sort();
const safe=(v:DocumentValue):boolean=>Array.isArray(v)?v.every(safe):!isDocumentObject(v)||Object.entries(v).every(([k,x])=>!['__proto__','constructor','prototype'].includes(k)&&safe(x));
const parentOf=(path:string)=>path.includes('/')?path.slice(0,path.lastIndexOf('/')):'.';
interface ProjectFile {readonly path:string;readonly bytes:Uint8Array;readonly before:MigrationObservation}

/** Present the proposed metadata to the actual V2 loader without creating
 * even a directory. All modules/templates and other files remain native. */
function proposedProjectFiles(files:LocalFileAccess,paths:MigrationPaths,root:string,plan:readonly ProjectFile[]):LocalFileAccess{
    const key=(path:string)=>paths.relative(root,path).split(paths.sep).join('/');
    const proposed=new Map(plan.map(p=>[p.path,p.before.kind==='file'?p.before.bytes:p.bytes]));
    const directories=new Set<string>();
    for(const file of proposed.keys())for(let parent=parentOf(file);parent!=='.';parent=parentOf(parent))directories.add(parent);
    const virtualKind=(path:string)=>proposed.has(key(path))?'file' as const:directories.has(key(path))?'directory' as const:undefined;
    return {
        canonicalPath:async path=>virtualKind(path)?paths.resolve(path):files.canonicalPath(path),
        readBytes:async path=>proposed.get(key(path))??files.readBytes(path),
        inspect:async path=>virtualKind(path)??files.inspect(path),
        inspectEntry:async path=>virtualKind(path)??(files.inspectEntry??files.inspect)(path),
        readDirectoryEntries:async path=>{
            const existing=await files.inspect(path)==='directory'?await files.readDirectoryEntries!(path):[];
            const entries=new Map(existing.map(e=>[e.name,e]));
            const dir=key(path)||'.';
            for(const child of directories)if(parentOf(child)===dir)entries.set(child.split('/').at(-1)!,{name:child.split('/').at(-1)!,kind:'directory'});
            for(const child of proposed.keys())if(parentOf(child)===dir)entries.set(child.split('/').at(-1)!,{name:child.split('/').at(-1)!,kind:'file'});
            return [...entries.values()];
        }
    };
}

/** Only selected scripts are translated. A script reference in the old
 * dictionary uses module (not generation's moduleDetails) in V2. */
function rewriteScriptText(text:string):string{
    return migrateTemplateText(text.replace(/\$\{packageDetails\.guards\./g,'${packageDetails.'),false)
        .replace(/\$\{moduleDetails(?=\.|\})/g,'${module');
}
function migrateGuard(v:DocumentValue,label:string):DocumentValue{
    if(typeof v==='boolean')return v;
    if(typeof v==='string')return rewriteScriptText(v);
    const d=object(v,label);
    if(Object.keys(d).some(k=>!['value','default'].includes(k))||typeof d.value!=='string'||
        (d.default!==undefined&&typeof d.default!=='boolean'))throw Error(label+': unsupported guard');
    return {value:rewriteScriptText(d.value),...(d.default===undefined?{}:{default:d.default})};
}
function translateScript(name:string,input:DocumentValue,legacyManager:string,warnings:Set<string>):DocumentObject{
    const label='Legacy script '+name,d=object(input,label);
    const supported=['description','commands','guard','inLinksOrder','osGuard','showShell','commandArgs','env'];
    if(Object.keys(d).some(k=>!supported.includes(k)))throw Error(label+': unsupported fields '+keys(d).filter(k=>!supported.includes(k)).join(', '));
    if(!nonBlank(d.description)||!Array.isArray(d.commands)||!d.commands.length)throw Error(label+': expected description and commands');
    for(const k of ['env','commandArgs'])if(Object.keys(dictionary(d[k],label+'.'+k)).length)throw Error(label+': '+k+' requires manual migration');
    for(const k of ['showShell','inLinksOrder'])if(d[k]!==undefined&&typeof d[k]!=='boolean')throw Error(label+': '+k+' must be boolean');
    if(d.showShell)warnings.add(label+': showShell not migrated');
    if(d.osGuard!==undefined&&!nonBlank(d.osGuard))throw Error(label+': invalid osGuard');
    const rewrite=(text:string)=>{
        // Preserve the manager used by an explicitly requested legacy script;
        // V2's standard workflows still use pnpm.
        const rewritten=rewriteScriptText(text).replace(/\$\{packageManager\}/g,legacyManager);
        valueOrThrow(compileTextTemplate(rewritten));return rewritten;
    };
    const steps=d.commands.map((entry,i):DocumentObject=>{
        const commandLabel=label+' command '+(i+1),c=typeof entry==='string'?{command:entry}:object(entry,commandLabel);
        if(Object.keys(c).some(k=>!['command','name','guard','directory','status','executionScope'].includes(k)))throw Error(commandLabel+': unsupported command fields');
        if(!nonBlank(c.command))throw Error(commandLabel+': expected command');
        if(c.executionScope!==undefined&&c.executionScope!=='eachPackage'&&c.executionScope!=='oncePerWorkSpace')throw Error(commandLabel+': unsupported scope');
        if(c.status!==undefined&&typeof c.status!=='boolean')throw Error(commandLabel+': status must be boolean');
        if(d.guard!==undefined&&c.guard!==undefined)throw Error(commandLabel+': combined script and command guards require manual migration');
        const workspace=c.executionScope==='oncePerWorkSpace';
        const text=c.command==='js:process.cwd()'?'file:pwd':c.command.replace(/^file:mkdir(?=\()/,'file:mkDir');
        const executor=/^([a-zA-Z][\w-]*):/.exec(text)?.[1];
        if(executor!==undefined&&!['shell','file'].includes(executor))throw Error(commandLabel+': unsupported legacy executor; migrate manually');
        if(executor==='file'&&/\$\{laobanDirectory\}/.test(text))throw Error(commandLabel+': project-relative file operation needs manual migration (V2 file operations are working-directory relative)');
        const command=rewrite(text);
        if(c.directory!==undefined&&!nonBlank(c.directory))throw Error(commandLabel+': invalid directory');
        const guard=c.guard??d.guard;
        if(workspace&&(/\$\{module[.}]/.test(command)||guard!==undefined&&JSON.stringify(guard).includes('packageDetails')))
            throw Error(commandLabel+': workspace command references module metadata');
        return {command,...(workspace?{scope:'workspace',singleton:true}:{}),
            ...(c.name===undefined?{}:{name:c.name}),
            ...(guard===undefined?{}:{guard:migrateGuard(guard,commandLabel)}),
            ...(c.directory===undefined?{}:{directory:rewrite(c.directory as string)}),
            ...(c.status===undefined?{}:{status:c.status}),
            ...(d.inLinksOrder===undefined?{}:{linksOrder:workspace?false:d.inLinksOrder})};
    });
    return {description:d.description,...(d.osGuard===undefined?{}:{osGuard:d.osGuard}),script:steps};
}

export async function migrationProject(context:ExecutionContext,services:InspectCommandServices,options:MigrationProjectOptions):Promise<void>{
    const report=<T>(r:ErrorsOr<T>)=>reportOutcome(r,services.error);
    const {configFiles:files,migrationPaths:paths,formats}=services,syntax=services.executors?.syntax??standardExecutorSyntax;
    const root=report(await findMigrationRoot(files,paths,options.directory??services.cwd()));
    const inventory=await discoverMigration(files,paths,formats,root,services.loadWorkspace,syntax,services.legacyResources);
    if(inventory.project.legacy.state!=='valid')throw Error('Project conversion requires a valid legacy laoban.json');
    if(inventory.legacyParents.some(p=>p.state!=='local'&&p.state!=='bundled'))throw Error('Cannot resolve legacy configuration parents; see migration status --full');
    if(inventory.project.state==='invalid'||inventory.project.state==='conflict')throw Error('Invalid or conflicting project configuration; see migration status --full');
    if(inventory.modules.some(m=>m.legacy.state!=='missing'&&m.state!=='both'||m.state==='invalid'||m.state==='conflict'))
        throw Error('Convert all valid legacy module descriptors before project configuration');
    if(inventory.diagnostics.some(d=>d.severity==='error'&&['scan-failed','duplicate-legacy-module','duplicate-current-module','unknown-legacy-template'].includes(d.code)))
        throw Error('Invalid or incomplete module inventory; see migration status --full');
    if(inventory.version.state==='invalid'||inventory.version.state==='conflict'||inventory.version.state==='legacy-only')throw Error('Convert the legacy version before project configuration');
    if(!services.migrationAccess||!services.migrationWorkflowSource||!services.loadProposedMigrationWorkspace)throw Error('Project migration services are unavailable');
    const access=services.migrationAccess(root),inspect=files.inspectEntry??files.inspect;
    const sourceBytes=new Map<string,Uint8Array>(),cache=new Map<string,DocumentObject>(),active=new Set<string>();
    const warnings=new Set<string>();
    // The status inventory de-duplicates findings. The conversion must instead
    // merge each parent's effective subtree in authored order (including diamonds).
    async function localRead(path:string):Promise<Uint8Array>{
        valueOrThrow(portablePath(path));let current=root;
        const parts=path.split('/');
        for(const [i,part] of parts.entries()){
            current=paths.join(current,part);
            if(await inspect(current)!==(i===parts.length-1?'file':'directory'))throw Error('Missing or nonordinary configuration input: '+path);
        }
        return files.readBytes(current);
    }
    function resolve(base:string,ref:string):string{
        if(base.startsWith(prefix)||ref.startsWith('@laoban@')){
            const resolved=bundledTarget(base,ref);if(!resolved)throw Error('Unsafe bundled configuration reference: '+ref);return resolved;
        }
        if(paths.isAbsolute(ref)||/^[a-z][a-z0-9+.-]*:/i.test(ref))throw Error('External configuration reference: '+ref);
        return valueOrThrow(portablePath(paths.relative(root,paths.resolve(root,base,ref)).split(paths.sep).join('/')));
    }
    async function load(path:string):Promise<DocumentObject>{
        if(active.has(path))throw Error('Legacy configuration parent cycle: '+path);
        const cached=cache.get(path);if(cached)return cached;
        active.add(path);
        try{
            let bytes:Uint8Array;
            if(path.startsWith(prefix)){
                const source=services.legacyResources.get(path.slice(prefix.length));
                if(source===undefined)throw Error('Missing bundled configuration: '+path);
                bytes=new TextEncoder().encode(source);
            }else{bytes=await localRead(path);sourceBytes.set(path,bytes);}
            const doc=object(valueOrThrow(decodeDocument(path,bytes,formats)),path);
            if(!safe(doc))throw Error(path+': unsafe configuration key');
            const {parents,...own}=doc;
            let merged:DocumentObject={};
            for(const ref of valueOrThrow(configurationReferences(doc)))
                merged=deepCombineTwoObject(merged,await load(resolve(parentOf(path),ref)));
            merged=deepCombineTwoObject(merged,own);
            cache.set(path,merged);return merged;
        }finally{active.delete(path);}
    }
    const legacy=await load('laoban.json');
    const properties=dictionary(legacy.properties,'properties');
    const scripts=dictionary(legacy.scripts,'scripts');
    const legacyManager=legacy.packageManager??'yarn';
    if(!nonBlank(legacyManager)||!(/^[a-zA-Z0-9_-]+$/.test(legacyManager)))throw Error('Invalid legacy packageManager');
    if(legacy.versionFile!==undefined&&legacy.versionFile!=='version.txt'&&legacy.versionFile!=='${laobanDirectory}/version.txt')throw Error('Custom legacy versionFile requires manual migration');
    const runner=options.testRunner??properties.testRunner??(Object.hasOwn(properties,'jest')?'jest':'node');
    if(runner!=='node'&&runner!=='jest')throw Error('testRunner must be node or jest');
    if(legacyManager!=='pnpm')warnings.add('Legacy packageManager '+legacyManager+' is not migrated; V2 workflows use pnpm. Review the root package manifest, workspace file and lockfile before running them.');
    if(properties.workspaceDependencyVersion===undefined)warnings.add('V2 internal dependency links use workspace:*; external dependency versions remain in properties.');
    if(legacy.throttle!==undefined)warnings.add('Legacy throttle not migrated; V2 uses machine-local config.yaml localWorkers.');
    for(const k of keys(dictionary(legacy.defaultEnv,'defaultEnv')))warnings.add('Legacy defaultEnv.'+k+' not migrated; configure the environment separately.');
    const mapped=new Set(['name','description','parents','properties','templates','scripts','packageManager','versionFile','templateDir','throttle','defaultEnv','log','status','profile']);
    for(const k of keys(legacy))if(!mapped.has(k))warnings.add('Legacy configuration field '+k+' not migrated; review manually.');
    for(const k of ['log','status','profile'])if(legacy[k]!==undefined)warnings.add('Legacy '+k+' setting not migrated; V2 uses its own session reporting.');
    if(inventory.templates.legacy.some(t=>t.state!=='valid'))throw Error('Resolve invalid legacy templates before project configuration');
    const expected=inventory.templates.legacy.map(t=>t.name).sort();
    // A folder catalogue permits implicit definitions, but migration requires
    // the explicit descriptor created by the previous stage for every template.
    let catalogNames:string[]=[];
    if(expected.length||await inspect(paths.join(root,'.laoban','templates2'))!==undefined){
        // Guard directory ancestors before loading the native folder catalogue.
        for(const folder of ['.laoban','.laoban/templates2']){
            if(await inspect(paths.join(root,...folder.split('/')))!=='directory')throw Error('Convert legacy templates first: missing or nonordinary '+folder);
        }
        const catalog=valueOrThrow(await loadFolderTemplateCatalog(files,paths.join(root,'.laoban'),'templates2',formats));
        catalogNames=[...catalog.definitions.keys()].sort();
        if(expected.some(name=>!catalog.definitions.has(name)))throw Error('Convert all legacy templates first; missing: '+expected.filter(name=>!catalog.definitions.has(name)).join(', '));
        for(const [name,def] of catalog.definitions){
            if((await access.observe('.', '.laoban/templates2/'+name+'/template.yaml')).kind!=='file')throw Error('Missing converted descriptor for '+name);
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
            ?sameDocument(document,valueOrThrow(decodeDocument(path,before.bytes,formats)))
            :bytesEqual(before.bytes,bytes)))throw Error('Existing project migration target differs; leaving untouched: '+path);
        plan.push({path,bytes,before});
    };
    for(const path of [...bundlePaths,reporter]){
        const entries=bundled.filter(f=>f.path===path);
        if(entries.length!==1)throw Error('Missing or duplicate standard V2 workflow resource: '+path);
        const bytes=entries[0]!.bytes;
        if(path.endsWith('.yaml')){
            const doc=object(valueOrThrow(decodeDocument(path,bytes,formats)),path);
            valueOrThrow(canonicaliseContribution(path,doc,syntax));
            for(const name of keys(dictionary(doc.scripts,path+'.scripts')))reservedScripts.add(name);
            await prepare(path,bytes,doc);
        }else await prepare(path,bytes);
    }
    const selected=options.scripts===undefined?[]:options.scripts.split(',').map(s=>s.trim());
    if(selected.some(s=>!s)||new Set(selected).size!==selected.length)throw Error('--scripts requires a comma-separated list of distinct legacy script names');
    const migrated:DocumentObject=Object.fromEntries(selected.map(name=>{
        if(!Object.hasOwn(scripts,name))throw Error('Unknown legacy script: '+name);
        if(reservedScripts.has(name))throw Error('Legacy script '+name+' conflicts with a standard V2 command; use the V2 command or migrate manually under another name');
        return [name,translateScript(name,scripts[name]!,legacyManager,warnings)];
    }));
    valueOrThrow(resolveScripts(syntax,valueOrThrow(parseScriptFragments(target,migrated))));
    const doc:DocumentObject={
        ...(legacy.name===undefined?{}:{name:legacy.name}),...(legacy.description===undefined?{}:{description:legacy.description}),
        ...(catalogNames.length?{templates:'templates2'}:{}),
        parents:bundlePaths.map(p=>p.slice('.laoban/'.length,-'.yaml'.length)),
        properties:{...properties,packageManager:'pnpm',testRunner:runner},
        ...(selected.length?{scripts:migrated}:{})
    };
    if(properties.packageManager!==undefined&&properties.packageManager!=='pnpm')warnings.add('Legacy properties.packageManager replaced by pnpm for V2 workflows.');
    valueOrThrow(parseProject(root,doc));valueOrThrow(canonicaliseContribution(target,doc,syntax));
    const bytes=valueOrThrow(encodeDocument(target,doc,formats));
    if(!sameDocument(doc,valueOrThrow(decodeDocument(target,bytes,formats))))throw Error('Serialisation changed project configuration');
    await prepare(target,bytes,doc); // root marker is created last, after its dependencies
    const workspace=report(await services.loadProposedMigrationWorkspace(root,proposedProjectFiles(files,paths,root,plan)));
    const owned=workspace.projects.flatMap(p=>ownedModules(p.key,p.identity,p.modules));
    valueOrThrow(buildModuleGraph(owned));
    const discovered=new Set(owned.map(m=>m.module.name));
    for(const m of inventory.modules)if(m.current.name&&!discovered.has(m.current.name))
        warnings.add('Converted module not included by V2 discovery: '+m.directory);
    if(owned.some(m=>m.module.language!=='typescript'))warnings.add('Non-TypeScript modules require their own V2 workflow contributions; standard migrated workflows target TypeScript.');
    if(!options.dryRun){
        for(const [path,before] of sourceBytes)if(!bytesEqual(before,await localRead(path)))throw Error('Legacy configuration changed: '+path);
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
    if(options.clip){
        if(!services.copyToClipboard)report(errors('Clipboard output is unavailable in this environment'));
        try{await services.copyToClipboard!(text);}catch(e){report(makeErrorFromException('Copy project migration report to clipboard',e));}
    }
}
