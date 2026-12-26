import {decodeDocument,encodeDocument,isDocumentObject} from '@laoban/config-discovery';
import type {DocumentObject,DocumentValue} from '@laoban/config-discovery';
import {valueOrThrow,errors,isErrors} from '@laoban/errors';
import {portablePath,parseTemplate,resolveTemplates} from '@laoban/template-config';
import type {TemplateDefinition} from '@laoban/template-config';
import type {ExecutionContext} from '@laoban/observability';
import {reportOutcome} from '@laoban/command-support';
import {discoverMigration,findMigrationRoot,bundledTarget} from './migration-inventory';
import type {MigrationCommandServices} from './index';
import type {MigrationConvertOptions} from './migration-convert';
import {migrationCatalogue} from './migration-catalogue';
import {defaultMigratedBuild,migrateBuildScript} from './migration-builds';
import {sameObservation} from './migration-convert';
import {isRetiredLegacyPostProcessor} from './migration-post-processors';

const prefix='@laoban@/';
const encoder=new TextEncoder(),decoder=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true});
const bytesEqual=(a:Uint8Array,b:Uint8Array)=>a.length===b.length&&a.every((v,i)=>v===b[i]);
const nonEmpty=(v:unknown):v is string=>typeof v==='string'&&v.trim().length>0;
interface Layer {readonly source:string;readonly templated:boolean;readonly parse?:string}
interface LegacyFile {readonly target:string;readonly layers:readonly Layer[];readonly sample:boolean;readonly packageJson:boolean}
interface LegacyTemplate {readonly files:ReadonlyMap<string,LegacyFile>;readonly parents:readonly string[];readonly own:ReadonlySet<string>;readonly deleted:boolean}
interface PlannedFile {readonly target:string;readonly bytes:Uint8Array;readonly previous?:Uint8Array}

/** V1's packageDetails dictionary is moduleDetails in V2. Project properties
 * are promoted into the V2 dictionary. Entire JSON string substitutions use
 * JSON escaping rather than interpolating raw text inside quotes. */
export function migrateTemplateText(text:string,json:boolean):string{
    const rewrite=(expression:string)=>expression
        .replace(/^packageDetails(?=\.|$)/,'moduleDetails')
        .replace(/^moduleDetails\.description$/,"moduleDetails.description|default('')")
        .replace(/^properties\.([^|]+)(?=\||$)/,(_match,key:string)=>key.includes('.')?"null|defaultFrom("+JSON.stringify(JSON.stringify(key))+")":key);
    let result=text.replace(/\$\{([^{}]+)\}/g,(_match,e:string)=>'${'+rewrite(e)+'}');
    if(json)result=result.replace(/"\$\{([^{}]+)\}"/g,(_match,e:string)=>'${'+e+'|json}');
    return result;
}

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
    const sourceCache=new Map<string,Uint8Array>();
    const read=async(path:string):Promise<Uint8Array>=>{
        const cached=sourceCache.get(path);if(cached)return cached;
        let bytes:Uint8Array;
        if(path.startsWith(prefix)){
            const text=services.legacyResources.get(path.slice(prefix.length));
            if(text===undefined)throw Error('Missing bundled source: '+path);
            bytes=encoder.encode(text);
        }else{
            valueOrThrow(portablePath(path));
            let current=root;
            for(const [i,part] of path.split('/').entries()){
                current=paths.join(current,part);
                if(await inspect(current)!==(i===path.split('/').length-1?'file':'directory'))throw Error('Missing or nonordinary source: '+path);
            }
            bytes=await files.readBytes(current);
        }
        sourceCache.set(path,bytes);return bytes;
    };
    const parentOf=(p:string)=>p.includes('/')?p.slice(0,p.lastIndexOf('/')):'.';
    const resolve=(base:string,ref:string):string=>{
        if(base.startsWith(prefix)||ref.startsWith('@laoban@')){
            const result=bundledTarget(base,ref);if(!result)throw Error('Unsafe bundled reference: '+ref);return result;
        }
        if(paths.isAbsolute(ref)||/^[a-z][a-z0-9+.-]*:/i.test(ref))throw Error('External reference: '+ref);
        const absolute=paths.resolve(root,base,ref),relative=paths.relative(root,absolute).split(paths.sep).join('/');
        return valueOrThrow(portablePath(relative));
    };
    const cache=new Map<string,LegacyTemplate>(),active=new Set<string>();
    async function load(descriptor:string):Promise<LegacyTemplate>{
        const cached=cache.get(descriptor);if(cached)return cached;
        if(active.has(descriptor))throw Error('Template inheritance cycle: '+descriptor);
        active.add(descriptor);
        try{
            const doc=valueOrThrow(decodeDocument(files.paths,descriptor,await read(descriptor),formats));
            if(!isDocumentObject(doc))throw Error('Expected template object');
            const folder=parentOf(descriptor),effective=new Map<string,LegacyFile>(),parents:string[]=[],own=new Set<string>();
            let deleted=false;
            for(const p of doc.parent===undefined?[]:Array.isArray(doc.parent)?doc.parent:[doc.parent]){
                const ref=typeof p==='string'?p:isDocumentObject(p)?p.src:undefined;
                if(!nonEmpty(ref))throw Error('Invalid template parent');
                const path=resolve(folder,ref)+'/.template.json';parents.push(path);
                for(const [target,f] of (await load(path)).files)effective.set(target,f);
                if(isDocumentObject(p)&&p.delete!==undefined){
                    if(!Array.isArray(p.delete)||!p.delete.every(nonEmpty))throw Error('Invalid parent delete declaration');
                    for(const target of p.delete){effective.delete(target);deleted=true;}
                }
            }
            const entries=Array.isArray(doc.files)?doc.files.map(item=>[undefined,item] as const):
                isDocumentObject(doc.files)?Object.entries(doc.files):undefined;
            if(!entries)throw Error('Expected template files array or map');
            for(const [key,raw] of entries){
                if(!isDocumentObject(raw))throw Error('Invalid legacy file declaration');
                const target=raw.target??key??raw.file;
                if(!nonEmpty(target))throw Error('Missing target');
                valueOrThrow(portablePath(target,true));
                own.add(target);
                const supported=new Set(['file','source','target','sample','directory','template','templated','mergeWithParent','postProcess']);
                for(const k of Object.keys(raw))if(!supported.has(k))throw Error(target+': unsupported file field '+k);
                if(raw.directory!==undefined){
                    if(!isDocumentObject(raw.directory)||Object.keys(raw.directory).length)throw Error(target+': unsupported nested directory declaration');
                    warnings.add(descriptor+': empty directory '+target+' needs manual review (V2 generates files only)');continue;
                }
                if(raw.sample!==undefined&&typeof raw.sample!=='boolean')throw Error(target+': invalid sample flag');
                const syntax=raw.templated??raw.template;
                if(syntax!==undefined&&syntax!=='${}'&&!(isDocumentObject(syntax)&&syntax.as==='${}'&&Object.keys(syntax).length===1))
                    throw Error(target+': unsupported templating syntax');
                const src=raw.file??raw.source??(nonEmpty(doc.defaultSrcPrefix)?doc.defaultSrcPrefix.replace(/\/$/,'')+'/'+target:target);
                const sources=Array.isArray(src)?src:[src];
                if(!sources.length||!sources.every(nonEmpty))throw Error(target+': invalid source');
                const post=raw.postProcess;
                const pkg=typeof post==='string'?/^packageJson\(([^()]*)\)$/.exec(post):null;
                if(post!==undefined&&!pkg&&!isRetiredLegacyPostProcessor(post))
                    throw Error(target+': unsupported post-processor '+String(post));
                if(pkg&&target!=='package.json')throw Error('packageJson post-processor requires package.json target');
                const merge=raw.mergeWithParent;
                if(merge!==undefined&&(typeof merge!=='string'||!formats.has(merge)))throw Error(target+': unsupported merge format');
                const previous=effective.get(target),parse=pkg?'json':typeof merge==='string'?merge:undefined;
                const layers:Layer[]=[];
                if(pkg?.[1])layers.push({source:resolve(folder,pkg[1]),templated:true,parse:'json'});
                if(parse&&merge&&previous)layers.push(...previous.layers.map(l=>({...l,parse})));
                for(const source of sources)layers.push({source:resolve(folder,source),templated:syntax!==undefined,...(parse?{parse}:{})});
                if(layers.length>1&&!parse)throw Error(target+': multiple sources require structured merge');
                // packageJson's named base can also occur in the inherited layers.
                const unique=layers.filter((l,i)=>layers.findIndex(x=>x.source===l.source)===i);
                effective.set(target,{target,layers:unique,sample:raw.sample===true,packageJson:!!pkg||!!(merge&&previous?.packageJson)});
            }
            const result={files:effective,parents,own,deleted};cache.set(descriptor,result);return result;
        }finally{active.delete(descriptor);}
    }
    const rootPackage=await inspect(paths.join(root,'package.json'))==='file'
        ?valueOrThrow(decodeDocument(files.paths,'package.json',await read('package.json'),formats)):{};
    const compilerPackage=isDocumentObject(rootPackage)?rootPackage:{};
    const definitions=new Map<string,TemplateDefinition>(),planned:PlannedFile[]=[];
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
            // Keep V2 inheritance for nonoverlapping single-parent cases.
            // V1 deletes or replacement layers require effective flattening.
            const parentPath=legacy.parents.length===1?legacy.parents[0]:undefined;
            const parent=parentPath&&!legacy.deleted&&[...legacy.own].every(t=>!cache.get(parentPath)!.files.has(t))?registered.get(parentPath):undefined;
            if(legacy.parents.length&&!parent)warnings.add(entry.path+': flattened legacy inheritance to preserve file selection and merge order');
            const specs:DocumentObject[]=[];
            const selected=[...legacy.files.values()].filter(f=>!parent||legacy.own.has(f.target));
            let index=0;
            // Preserve no-emit semantics in differently named legacy React
            // templates as well as the conventional react template.
            let noEmit=name==='react';
            for(const layer of legacy.files.get('tsconfig.json')?.layers??[]){
                const config=decodeDocument(files.paths,'tsconfig.json',await read(layer.source),formats);
                if(!isErrors(config)&&isDocumentObject(config.value)&&isDocumentObject(config.value.compilerOptions)&&
                    typeof config.value.compilerOptions.noEmit==='boolean')noEmit=config.value.compilerOptions.noEmit;
            }
            for(const f of selected){
                // Only supply a default when the complete effective legacy
                // manifest has no build declaration. Existing scripts win.
                const manifests=f.packageJson?await Promise.all(f.layers.map(async l=>
                    valueOrThrow(decodeDocument(files.paths,'package.json',await read(l.source),formats)))):[];
                const hasBuild=manifests.some(d=>isDocumentObject(d)&&isDocumentObject(d.scripts)&&Object.hasOwn(d.scripts,'build'));
                for(const [i,layer] of f.layers.entries()){
                    const bytes=await read(layer.source);
                    const filename=f.layers.length===1&&f.target.toLowerCase()!=='template.yaml'&&!f.target.toLowerCase().startsWith('layers/')?f.target:'layers/'+String(++index).padStart(3,'0')+'/'+f.target;
                    const target=folder+'/'+filename;
                    const templated=layer.templated;
                    const render=(source:Uint8Array)=>templated?encoder.encode(migrateTemplateText(decoder.decode(source),layer.parse==='json')):source;
                    const old=render(bytes);
                    const manifest=manifests[i];
                    const upgraded=isDocumentObject(manifest)?migrateBuildScript(manifest,
                        !hasBuild&&i===f.layers.length-1&&legacy.files.has('tsconfig.json')?defaultMigratedBuild(templated?compilerPackage:{},noEmit):undefined):manifest;
                    const next=upgraded!==manifest&&isDocumentObject(upgraded)?
                        render(valueOrThrow(encodeDocument(files.paths,'package.json',upgraded,formats))):old;
                    planned.push({target,bytes:next,...(bytesEqual(old,next)?{}:{previous:old})});
                    specs.push({file:filename,...(filename===f.target?{}:{target:f.target}),
                        ...(templated?{template:'dollarsBrace'}:{}),...(layer.parse?{parse:layer.parse}:{}),
                        ...(f.sample?{ownership:'create-if-missing'}:{}),
                        ...(f.packageJson&&i===f.layers.length-1?{inject:[{from:"moduleDetails.packageJson|defaultFrom('languageContributions')",to:''}]}:{})});
                }
            }
            // All legacy npm templates use the existing TypeScript/npm language
            // contributor for dependency links (node/react included).
            const doc:DocumentObject={...(parent?{parent}:{}),language:[...legacy.files.values()].some(f=>f.packageJson)?'typescript':'custom',files:specs};
            const descriptor=folder+'/template.yaml';
            definitions.set(name,valueOrThrow(parseTemplate(files.paths,name,descriptor,doc,formats)));
            planned.push({target:descriptor,bytes:valueOrThrow(encodeDocument(files.paths,descriptor,doc,formats))});
        }catch(e){problems.push(entry.name+': '+String(e));}
    }
    if(problems.length)throw Error(problems.join('\n'));
    valueOrThrow(resolveTemplates(definitions));
    const seen=new Set<string>();
    for(const p of planned){const key=p.target.toLowerCase();if(seen.has(key))throw Error('Conflicting template migration path: '+p.target);seen.add(key);}
    for(const key of seen){const parts=key.split('/');for(let i=1;i<parts.length;i++)if(seen.has(parts.slice(0,i).join('/')))throw Error('File/parent path collision: '+key);}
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
        const replacement=before.kind==='file'&&p.previous!==undefined&&bytesEqual(before.bytes,p.previous)&&!bytesEqual(before.bytes,p.bytes);
        if(replacement&&!access.replace)throw Error('Migration repair access is unavailable: '+p.target);
        if(before.kind!=='missing'&&!replacement&&(before.kind!=='file'||!bytesEqual(before.bytes,p.bytes)))throw Error('Existing template differs; leaving it untouched: '+p.target);
        plan.push({...p,before,action:before.kind==='missing'?'create':replacement?'replace':'unchanged'});
    }
    for(const entry of templates)await checkExtras(cataloguePath+'/'+entry.name);
    if(!options.dryRun){
        for(const [source,bytes] of [...sourceCache]){
            sourceCache.delete(source);
            if(!bytesEqual(bytes,await read(source)))throw Error('Legacy template source changed: '+source);
        }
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
