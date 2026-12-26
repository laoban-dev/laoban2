import type {PathOperations} from '@laoban/config-discovery';
import {errors, value, isErrors, flatMapErrorsOr, flatMapErrorsOrK, mapErrorsOr, flattenArrayOfErrorsOr, makeErrorFromException} from '@laoban/errors';
import type {ErrorsOr} from '@laoban/errors';
import {dependencyOrder} from '@laoban/graph';
import type {DiscoveredGraph, Fragment} from '@laoban/graph';
import {isDocumentObject, decodeDocument} from '@laoban/config-discovery';
import type {DocumentValue, LocalFileAccess, OrderedContribution, StructuredFileFormats} from '@laoban/config-discovery';
import {compileTextTemplate, compileValueTemplate} from '@laoban/template';

export type Ownership = 'managed' | 'create-if-missing';
export type StructuredFormat = string;
export interface Injection {readonly from: string; readonly to: string}
export interface TemplateFile {
    readonly source: string;
    readonly sourceBase: string;
    readonly sourcePath: string;
    readonly target: string;
    readonly template?: 'dollarsBrace';
    readonly parse?: StructuredFormat;
    readonly preserveFormatting?: boolean;
    readonly ownership: Ownership;
    readonly inject: readonly Injection[];
}
export interface Initialisation {readonly whenMissing: string; readonly files: readonly TemplateFile[]}
export interface TemplateDefinition {
    readonly name: string;
    readonly declaration: string;
    readonly parent?: string;
    readonly language?: string;
    readonly files: readonly TemplateFile[];
    readonly initialise: readonly Initialisation[];
}
export interface EffectiveTemplate {
    readonly name: string;
    readonly lineage: readonly string[];
    readonly language?: string;
    readonly files: readonly TemplateFile[];
    readonly initialise: readonly Initialisation[];
}
export interface TemplateCatalog {
    readonly definitions: ReadonlyMap<string, TemplateDefinition>;
    readonly effective: ReadonlyMap<string, EffectiveTemplate>;
}
const nonBlank = (v:unknown): v is string => typeof v === 'string' && v.trim().length > 0;
const forbidden = new Set(['__proto__','constructor','prototype']);
/** Portable literal relative paths; never accept traversal, device names, or aliases. */
export function portablePath(path:string, target=false): ErrorsOr<string> {
    const parts=path.split('/');
    if(parts.some(p=>!p || p==='.' || p==='..' || /[\\:"<>|?*\x00-\x1f\x7f]/.test(p) ||
        /[. ]$/.test(p) || /^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(p)))
        return errors('Unsafe portable relative path: '+path);
    if(target && parts.some(p=>['.git','.laoban','module.laoban.yaml','node_modules'].includes(p.toLowerCase())))
        return errors('Reserved generation target: '+path);
    return value(path);
}
const at = <T>(prefix:string, result:ErrorsOr<T>):ErrorsOr<T> =>
    isErrors(result)?{...result,errors:result.errors.map(e=>prefix+': '+e)}:result;
function targetSyntax(path:string):ErrorsOr<unknown> {
    return path.includes('${') ? compileTextTemplate(path) : portablePath(path,true);
}
/** Destination paths are dotted object keys, with quoted segments for keys containing dots. */
export function injectionKeys(path:string):ErrorsOr<string[]> {
    if(path==='')return value([]);
    const keys:string[]=[]; let rest=path;
    while(rest.length){
        const match=/^(?:"((?:[^"\\]|\\.)*)"|([a-zA-Z0-9_@/+-]+))(\.|$)/.exec(rest);
        if(!match)return errors('Invalid injection destination: '+path);
        let key:string;
        try{key=match[1]===undefined?match[2]!:JSON.parse('"'+match[1]+'"');}catch{return errors('Invalid quoted injection destination: '+path);}
        if(!key || forbidden.has(key))return errors('Unsafe injection destination: '+path);
        keys.push(key);rest=rest.slice(match[0].length);
        if(!rest && match[3]==='.')return errors('Invalid injection destination: '+path);
    }
    return value(keys);
}
function parseInjection(v:DocumentValue):ErrorsOr<Injection>{
    if(!isDocumentObject(v)||!nonBlank(v.from)||typeof v.to!=='string')return errors('inject: expected {from, to}');
    return mapErrorsOr(flattenArrayOfErrorsOr<unknown>([compileValueTemplate('${'+v.from+'}'),injectionKeys(v.to)]),()=>({from:v.from as string,to:v.to as string}));
}
function parseFile(paths:Pick<PathOperations,'join'|'dirname'>,declaration:string, item:DocumentValue, formats:StructuredFileFormats, initial=false):ErrorsOr<TemplateFile>{
    const f=typeof item==='string'?{file:item}:item;
    if(!isDocumentObject(f)||!nonBlank(f.file))return errors('files: expected file name or object containing file');
    const {file,target=file,template,parse,ownership=initial?'create-if-missing':'managed',inject=[],preserveFormatting}=f;
    if(!nonBlank(target)|| (template!==undefined&&template!=='dollarsBrace') ||
        (parse!==undefined&&(typeof parse!=='string'||!formats.has(parse))) ||
        (ownership!=='managed'&&ownership!=='create-if-missing') || (initial&&ownership!=='create-if-missing') ||
        !Array.isArray(inject) || (inject.length>0&&parse===undefined) ||
        (preserveFormatting!==undefined&&typeof preserveFormatting!=='boolean') ||
        (preserveFormatting===true&&(typeof parse!=='string'||!formats.get(parse)?.editFields)))
        return errors('Invalid file definition: '+file);
    return flatMapErrorsOr(flattenArrayOfErrorsOr<unknown>([portablePath(file),targetSyntax(target)]),()=>
        mapErrorsOr(flattenArrayOfErrorsOr(inject.map(parseInjection)),injections=>({
            source:paths.join(paths.dirname(declaration),...file.split('/')),sourceBase:paths.dirname(declaration),sourcePath:file,target,ownership,inject:injections,
            ...(template===undefined?{}:{template}),...(parse===undefined?{}:{parse}),...(preserveFormatting===undefined?{}:{preserveFormatting})
        })));
}
function parseFiles(paths:Pick<PathOperations,'join'|'dirname'>,declaration:string, input:DocumentValue|undefined,formats:StructuredFileFormats,initial=false):ErrorsOr<TemplateFile[]>{
    return input===undefined?value([]):Array.isArray(input)?flattenArrayOfErrorsOr(input.map(f=>parseFile(paths,declaration,f,formats,initial))):errors('files: expected an array');
}
function parseInitialisation(paths:Pick<PathOperations,'join'|'dirname'>,declaration:string,input:DocumentValue|undefined,formats:StructuredFileFormats):ErrorsOr<Initialisation[]>{
    if(input===undefined)return value([]);
    const groups=Array.isArray(input)?input:[input];
    return flattenArrayOfErrorsOr(groups.map(group=>{
        if(!isDocumentObject(group)||!nonBlank(group.whenMissing)||!Array.isArray(group.files)||!group.files.length)
            return errors('initialise: expected whenMissing and non-empty files');
        const whenMissing=group.whenMissing;
        return flatMapErrorsOr(targetSyntax(whenMissing),()=>mapErrorsOr(parseFiles(paths,declaration,group.files,formats,true),files=>({whenMissing,files})));
    }));
}
export function parseTemplate(paths:Pick<PathOperations,'join'|'dirname'>,name:string,declaration:string,document:DocumentValue,formats:StructuredFileFormats):ErrorsOr<TemplateDefinition>{
    if(!isDocumentObject(document))return errors(declaration+': expected template object');
    const {parent,language,files,initialise}=document;
    if((parent!==undefined&&!nonBlank(parent))||(language!==undefined&&!nonBlank(language)))
        return errors(declaration+': parent and language must be non-empty strings');
    const parsedFiles=parseFiles(paths,declaration,files,formats), groups=parseInitialisation(paths,declaration,initialise,formats);
    return at(declaration,flatMapErrorsOr(parsedFiles,fs=>mapErrorsOr(groups,init=>({
        name,declaration,files:fs,initialise:init,...(parent===undefined?{}:{parent}),...(language===undefined?{}:{language})
    }))));
}
/** Append-only lineage, with a right-biased language. File grouping is deliberately
 * deferred until targets have been evaluated in the module dictionary. */
export function extendTemplate(parent:EffectiveTemplate|undefined,child:TemplateDefinition):EffectiveTemplate{
    const language=child.language??parent?.language;
    return {name:child.name,lineage:[...(parent?.lineage??[]),child.name],
        files:[...(parent?.files??[]),...child.files],initialise:[...(parent?.initialise??[]),...child.initialise],
        ...(language===undefined?{}:{language})};
}
export function resolveTemplates(definitions:ReadonlyMap<string,TemplateDefinition>):ErrorsOr<TemplateCatalog>{
    const root=''; const fragments=new Map<string,Fragment<TemplateDefinition|undefined>>();
    const names=[...definitions.keys()].sort();
    if(names.includes(root))return errors('Empty template name');
    for(const [name,d] of definitions){
        if(d.name!==name)return errors('Template name mismatch: '+name);
        if(d.parent!==undefined&&!definitions.has(d.parent))return errors('Template '+name+': missing parent '+d.parent);
        fragments.set(name,{value:d,references:d.parent===undefined?[]:[{reference:d.parent,resolved:d.parent}]});
    }
    fragments.set(root,{value:undefined,references:names.map(name=>({reference:name,resolved:name}))});
    const graph:DiscoveredGraph<TemplateDefinition|undefined>={root,fragments};
    return mapErrorsOr(at('Template inheritance',dependencyOrder(graph)),order=>{
        const effective=new Map<string,EffectiveTemplate>();
        for(const name of order){
            if(name===root)continue;
            const d=definitions.get(name)!;
            effective.set(name,extendTemplate(d.parent===undefined?undefined:effective.get(d.parent),d));
        }
        return {definitions:new Map(definitions),effective};
    });
}
/** Inspect every path segment from the declaring directory, refusing links. */
export async function readTemplateBytes(files:LocalFileAccess,base:string,path:string):Promise<ErrorsOr<Uint8Array>>{
    return flatMapErrorsOrK(portablePath(path),async relative=>{
        try{
            let current=base;
            const parts=relative.split('/');
            for(const [i,part] of parts.entries()){
                current=files.paths.join(current,part);
                if(await (files.inspectEntry??files.inspect)(current)!==(i===parts.length-1?'file':'directory'))
                    return errors('Expected non-linked template '+(i===parts.length-1?'file: ':'directory: ')+current);
            }
            return value(await files.readBytes(current));
        }catch(e){return makeErrorFromException('Read template '+path,e);}
    });
}
/** Folder mode recursively manages ordinary files at their existing relative paths.
 * Explicit declarations override discovery for their source files, including
 * initialisation sources; the descriptor itself is never copied. */
async function folderTemplate(files:LocalFileAccess,name:string,base:string,formats:StructuredFileFormats):Promise<ErrorsOr<TemplateDefinition>>{
    const declaration=files.paths.join(base,'template.yaml');
    const inspect=files.inspectEntry??files.inspect;
    const list=files.readDirectoryEntries;
    if(!list)return errors('Folder templates require directory listing support');
    try{
        const kind=await inspect(declaration);
        if(kind!==undefined&&kind!=='file')return errors('Expected ordinary template descriptor: '+declaration);
        const document=kind===undefined?value({} as DocumentValue):
            flatMapErrorsOr(await readTemplateBytes(files,base,'template.yaml'),bytes=>decodeDocument(files.paths,declaration,bytes,formats));
        const parsed=flatMapErrorsOr(document,d=>parseTemplate(files.paths,name,declaration,d,formats));
        if(isErrors(parsed))return parsed;
        const explicit=new Set([...parsed.value.files,...parsed.value.initialise.flatMap(g=>g.files)].map(f=>f.sourcePath));
        const implicit:string[]=[];
        async function walk(dir:string,prefix:string):Promise<void>{
            for(const entry of [...await list!(dir)].sort((a,b)=>a.name<b.name?-1:a.name>b.name?1:0)){
                const path=prefix+entry.name;
                if(path==='template.yaml')continue;
                const check=portablePath(path,true);
                if(isErrors(check))throw Error(check.errors.join('; '));
                const child=files.paths.join(dir,entry.name);
                const actual=await inspect(child);
                if(actual==='directory')await walk(child,path+'/');
                else if(actual==='file'){if(!explicit.has(path))implicit.push(path);}
                else throw Error('Expected ordinary template entry: '+child);
            }
        }
        await walk(base,'');
        return mapErrorsOr(parseFiles(files.paths,declaration,implicit,formats),fs=>({...parsed.value,files:[...parsed.value.files,...fs]}));
    }catch(e){return makeErrorFromException('Discover template '+name,e);}
}
type Registration={base:string;path:string;folder?:true};
async function folderRegistrations(files:LocalFileAccess,base:string,path:string):Promise<ErrorsOr<ReadonlyMap<string,Registration>>>{
    const checked=portablePath(path);if(isErrors(checked))return checked;
    if(!files.readDirectoryEntries)return errors('Folder templates require directory listing support');
    try{
        const inspect=files.inspectEntry??files.inspect;
        let directory=base;
        for(const part of path.split('/')){
            directory=files.paths.join(directory,part);
            if(await inspect(directory)!=='directory')return errors('Expected non-linked template directory: '+directory);
        }
        const found=new Map<string,Registration>(),seen=new Set<string>();
        for(const entry of [...await files.readDirectoryEntries(directory)].sort((a,b)=>a.name<b.name?-1:a.name>b.name?1:0)){
            const child=files.paths.join(directory,entry.name);
            if(entry.kind==='file')continue; // catalogue-level README etc.
            if(entry.kind!=='directory'||await inspect(child)!=='directory')return errors('Expected non-linked template directory: '+child);
            const valid=portablePath(entry.name,true);if(isErrors(valid))return valid;
            if(seen.has(entry.name.toLowerCase()))return errors('Ambiguous template name: '+entry.name);
            seen.add(entry.name.toLowerCase());
            found.set(entry.name,{base:directory,path:entry.name,folder:true});
        }
        return value(found);
    }catch(e){return makeErrorFromException('Discover template folder '+path,e);}
}
async function resolveRegistrations(files:LocalFileAccess,registrations:ReadonlyMap<string,Registration>,formats:StructuredFileFormats):Promise<ErrorsOr<TemplateCatalog>>{
    const cache=new Map<string,ErrorsOr<DocumentValue>>();
    const results:ErrorsOr<TemplateDefinition>[]=[];
    for(const [name,{base,path,folder}] of registrations){
        const file=files.paths.join(base,...path.split('/'));
        if(folder){results.push(await folderTemplate(files,name,file,formats));continue;}
        let document=cache.get(file);
        if(!document){
            document=flatMapErrorsOr(await readTemplateBytes(files,base,path),bytes=>decodeDocument(files.paths,file,bytes,formats));
            cache.set(file,document);
        }
        results.push(flatMapErrorsOr(document,d=>parseTemplate(files.paths,name,file,d,formats)));
    }
    return flatMapErrorsOr(flattenArrayOfErrorsOr(results),defs=>resolveTemplates(new Map(defs.map(d=>[d.name,d]))));
}
export async function loadFolderTemplateCatalog(files:LocalFileAccess,base:string,path:string,formats:StructuredFileFormats):Promise<ErrorsOr<TemplateCatalog>>{
    return flatMapErrorsOrK(await folderRegistrations(files,base,path),registrations=>resolveRegistrations(files,registrations,formats));
}
/** Undefined means legacy configuration with no template registry at all. */
export async function loadTemplateCatalog(files:LocalFileAccess,ordered:readonly OrderedContribution[],formats:StructuredFileFormats):Promise<ErrorsOr<TemplateCatalog|undefined>>{
    const registrations=new Map<string,Registration>();
    let declared=false;
    for(const [source,c] of ordered){
        if(!Object.hasOwn(c.otherFields,'templates'))continue;
        declared=true;
        if(c.inheritedBy!==undefined)return errors(source+': templates cannot be registered by a guarded contribution');
        const entries=c.otherFields.templates;
        if(typeof entries==='string'){
            const found=await folderRegistrations(files,files.paths.dirname(source),entries);
            if(isErrors(found))return at(source,found);
            for(const [name,registration] of found.value)registrations.set(name,registration);
            continue;
        }
        if(!isDocumentObject(entries))return errors(source+': templates must be a folder path or name-to-file object');
        for(const [name,path] of Object.entries(entries)){
            if(!nonBlank(name)||!nonBlank(path))return errors(source+': invalid template registration '+name);
            const checked=portablePath(path);if(isErrors(checked))return at(source,checked);
            registrations.set(name,{base:files.paths.dirname(source),path});
        }
    }
    return declared?resolveRegistrations(files,registrations,formats):value(undefined);
}
