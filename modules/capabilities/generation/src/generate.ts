import {errors, value, isErrors, flatMapErrorsOr, mapErrorsOr, flattenArrayOfErrorsOr, makeErrorFromException} from '@laoban/errors';
import type {ErrorsOr} from '@laoban/errors';
import type {DocumentObject, DocumentValue, LocalFileAccess, StructuredFileFormat, StructuredFileFormats} from '@laoban/config-discovery';
import {isDocumentObject} from '@laoban/config-discovery';
import type {ModuleContext} from '@laoban/module-discovery';
import {injectionKeys, portablePath, readTemplateBytes} from '@laoban/template-config';
import type {EffectiveTemplate, TemplateFile, Ownership} from '@laoban/template-config';
import {compileTextTemplate, compileValueTemplate, defaultFunctions} from '@laoban/template';
import type {TemplateFunction} from '@laoban/template';
import {deepCombineTwoObject} from '@laoban/records';

export type SourceFiles = ReadonlyMap<string, Uint8Array>;
export interface GeneratedFile {
    readonly target: string;
    readonly bytes: Uint8Array;
    readonly ownership: Ownership;
    readonly sources: readonly string[];
}
export interface GeneratedInitialisation {readonly whenMissing: string; readonly files: readonly GeneratedFile[]}
export interface GeneratedFiles {
    readonly files: readonly GeneratedFile[];
    readonly initialise: readonly GeneratedInitialisation[];
}
export interface LanguageContributions {
    readonly variables: DocumentObject;
    readonly files: ReadonlyMap<string, DocumentObject>;
}
export type LanguageContributor = (context:ModuleContext)=>ErrorsOr<LanguageContributions>;
export const typescriptContributions:LanguageContributor = context=>{
    const version=context.variables.workspaceDependencyVersion??'workspace:*';
    if(typeof version!=='string'||!version.trim())return errors('workspaceDependencyVersion must be a non-empty string');
    const versions=(names:ReadonlySet<string>)=>Object.fromEntries([...names].sort().map(name=>[name,version]));
    const {links,devLinks,peerLinks}=context.module.dependencies;
    const deps={dependencies:versions(links),devDependencies:versions(devLinks),peerDependencies:versions(peerLinks)};
    const descriptor={name:context.module.name,...(context.module.description===null?{}:{description:context.module.description}),...deps};
    return value({variables:deps,files:new Map([['package.json',descriptor]])});
};
export const standardLanguages:ReadonlyMap<string,LanguageContributor>=new Map([['typescript',typescriptContributions]]);
export interface GenerationOptions {
    readonly formats:StructuredFileFormats;
    readonly languages?:ReadonlyMap<string,LanguageContributor>;
    readonly functions?:ReadonlyMap<string,TemplateFunction>;
}
const at=<T>(prefix:string,r:ErrorsOr<T>):ErrorsOr<T>=>isErrors(r)?{...r,errors:r.errors.map(e=>prefix+': '+e)}:r;
const encoder=new TextEncoder();
const decoder=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true});
const forbidden=new Set(['__proto__','constructor','prototype']);
/** Validate every layer before merge so the records library never silently drops
 * authored unsafe keys. A structured file is an object, not an array/scalar. */
function safe(v:DocumentValue):boolean{
    return Array.isArray(v)?v.every(safe):isDocumentObject(v)?Object.entries(v).every(([k,x])=>!forbidden.has(k)&&safe(x)):true;
}
function object(v:DocumentValue|undefined):ErrorsOr<DocumentObject>{
    return isDocumentObject(v)&&safe(v)?value(v):errors('Expected a structured object with safe keys');
}
export const combineLayers=(layers:readonly DocumentObject[]):DocumentObject=>
    layers.reduce((a,b)=>deepCombineTwoObject(a,b,{concatenateArrays:true,nulls:'missing'}),{});
function injectAt(to:string,v:DocumentValue):ErrorsOr<DocumentObject>{
    if(!safe(v))return errors('Unsafe injected value');
    return flatMapErrorsOr(injectionKeys(to),keys=>object(keys.reduceRight<DocumentValue>((acc,key)=>({[key]:acc}),v)));
}
function renderPath(path:string,dictionary:DocumentObject,functions:ReadonlyMap<string,TemplateFunction>):ErrorsOr<string>{
    return flatMapErrorsOr(compileTextTemplate(path,functions),evaluate=>flatMapErrorsOr(evaluate(dictionary),p=>portablePath(p,true)));
}
interface ResolvedFile {readonly target:string;readonly spec:TemplateFile}
function readFile(spec:TemplateFile,sources:SourceFiles,dictionary:DocumentObject,functions:ReadonlyMap<string,TemplateFunction>):ErrorsOr<Uint8Array>{
    const bytes=sources.get(spec.source);
    if(bytes===undefined)return errors('Missing source '+spec.source);
    if(spec.template===undefined)return value(new Uint8Array(bytes));
    try{return flatMapErrorsOr(compileTextTemplate(decoder.decode(bytes),functions),evaluate=>mapErrorsOr(evaluate(dictionary),s=>encoder.encode(s)));}
    catch(e){return makeErrorFromException('Decode template '+spec.source,e);}
}
function layer(spec:TemplateFile,format:StructuredFileFormat,sources:SourceFiles,dictionary:DocumentObject,functions:ReadonlyMap<string,TemplateFunction>):ErrorsOr<{bytes:Uint8Array;documents:readonly DocumentObject[]}>{
    return flatMapErrorsOr(readFile(spec,sources,dictionary,functions),bytes=>
        flatMapErrorsOr(format.parse(spec.source,bytes),doc=>flatMapErrorsOr(object(doc),base=>
            mapErrorsOr(flattenArrayOfErrorsOr(spec.inject.map(injection=>
                flatMapErrorsOr(compileValueTemplate('${'+injection.from+'}',functions),evaluate=>
                    flatMapErrorsOr(evaluate(dictionary),v=>v===undefined?errors('Missing injection source '+injection.from):injectAt(injection.to,v))))),
                injections=>({bytes,documents:[base,...injections]})))));
}
/** Use the codec's scoped edit capability for a single authored document.
 * Compute the ordinary merge first, then modify only changed top-level fields.
 * Reject any codec edit that fails to reproduce that same document. */
function renderPreservingFormatting(spec:TemplateFile,codec:StructuredFileFormat,bytes:Uint8Array,base:DocumentObject,merged:DocumentObject):ErrorsOr<Uint8Array>{
    const edit=codec.editFields;
    if(!edit)return errors('Structured format does not support preserving formatting');
    const comparable=(doc:DocumentValue)=>JSON.stringify(doc,(_,v:unknown)=>isDocumentObject(v)?
        Object.fromEntries(Object.keys(v).sort().map(k=>[k,v[k]])):v);
    if(Object.keys(base).some(k=>!Object.hasOwn(merged,k)))return errors('preserveFormatting cannot remove fields');
    const edits=Object.entries(merged).filter(([k,v])=>!Object.hasOwn(base,k)||comparable(base[k]!)!==comparable(v))
        .map(([k,v])=>({path:[k],value:v}));
    return flatMapErrorsOr(edits.length?edit(spec.source,bytes,edits):value(bytes),edited=>
        flatMapErrorsOr(codec.parse(spec.source,edited),doc=>comparable(doc)===comparable(merged)?value(edited):
            errors('preserveFormatting edit changed the merged document')));
}
function renderGroup(target:string,specs:readonly TemplateFile[],sources:SourceFiles,dictionary:DocumentObject,functions:ReadonlyMap<string,TemplateFunction>,language:DocumentObject|undefined,local:DocumentValue|undefined,registry:StructuredFileFormats):ErrorsOr<GeneratedFile>{
    const last=specs.at(-1)!;
    if(specs.some(s=>s.ownership!==last.ownership))return errors('Conflicting ownership for '+target);
    const formats=new Set(specs.map(s=>s.parse));
    if(formats.size!==1)return errors('Conflicting parse formats for '+target);
    const format=last.parse,preserve=specs.some(s=>s.preserveFormatting);
    const output=(bytes:Uint8Array):GeneratedFile=>({target,bytes,ownership:last.ownership,sources:specs.map(s=>s.source)});
    if(format===undefined){
        if(preserve)return errors('preserveFormatting requires a structured format');
        if(local!==undefined)return errors('Module contribution requires a structured target: '+target);
        return mapErrorsOr(readFile(last,sources,dictionary,functions),output);
    }
    const codec=registry.get(format);
    if(!codec)return errors('Unknown structured file format: '+format);
    if(preserve&&(specs.length!==1||language!==undefined||local!==undefined))
        return errors('preserveFormatting requires a single source without language or module file contributions');
    const prefix=language===undefined?value({}):object(language);
    const suffix=local===undefined?value({}):object(local);
    return flatMapErrorsOr(prefix,p=>flatMapErrorsOr(flattenArrayOfErrorsOr(specs.map(s=>at(s.source,layer(s,codec,sources,dictionary,functions)))),layers=>
        flatMapErrorsOr(suffix,s=>{
            const merged=combineLayers([p,...layers.flatMap(layer=>layer.documents),s]);
            return mapErrorsOr(preserve?renderPreservingFormatting(last,codec,layers[0]!.bytes,layers[0]!.documents[0]!,merged):
                codec.serialise(merged),output);
        })));
}
function renderFiles(specs:readonly TemplateFile[],sources:SourceFiles,dictionary:DocumentObject,functions:ReadonlyMap<string,TemplateFunction>,language:ReadonlyMap<string,DocumentObject>,local:DocumentObject,formats:StructuredFileFormats):ErrorsOr<GeneratedFile[]>{
    return flatMapErrorsOr(flattenArrayOfErrorsOr(specs.map(spec=>mapErrorsOr(renderPath(spec.target,dictionary,functions),target=>({target,spec} as ResolvedFile)))),resolved=>{
        const groups=new Map<string,TemplateFile[]>();
        for(const {target,spec} of resolved){const group=groups.get(target)??[];group.push(spec);groups.set(target,group);}
        for(const target of Object.keys(local))if(!groups.has(target))return errors('Module contribution has no declared target: '+target);
        return flattenArrayOfErrorsOr([...groups].map(([target,group])=>at(target,renderGroup(target,group,sources,dictionary,functions,language.get(target),Object.hasOwn(local,target)?local[target]:undefined,formats))));
    });
}
/** Check the whole plan, including groups, before returning any files. */
function validateTargets(plan:GeneratedFiles):ErrorsOr<GeneratedFiles>{
    const targets=[...plan.files,...plan.initialise.flatMap(g=>g.files)].map(f=>f.target).sort();
    const seen=new Map<string,string>();
    for(const target of targets){
        const lower=target.toLowerCase();
        if(seen.has(lower))return errors('Conflicting generation targets: '+seen.get(lower)+' and '+target);
        seen.set(lower,target);
    }
    for(const [key,target] of seen){
        const parts=key.split('/');
        for(let i=1;i<parts.length;i++){
            const ancestor=seen.get(parts.slice(0,i).join('/'));
            if(ancestor!==undefined)return errors('File/parent target collision: '+ancestor+' and '+target);
        }
    }
    return value(plan);
}
/** Pure: reads only supplied knowledge/bytes, never writes or checks target state.
 * Language defaults, template layers, then module contributions. */
export function generateModule(context:ModuleContext,template:EffectiveTemplate,sources:SourceFiles,options:GenerationOptions):ErrorsOr<GeneratedFiles>{
    const language=template.language??context.module.language;
    if(language===null)return errors('No effective language for '+context.module.name);
    if(context.module.language!==null&&context.module.language!==language)return errors('Effective language mismatch');
    const contributor=(options.languages??standardLanguages).get(language);
    const functions=options.functions??defaultFunctions;
    const formats=options.formats;
    const raw=context.module.authored.contributions;
    const local=raw===undefined?value({}):object(raw);
    return flatMapErrorsOr(local,contributions=>flatMapErrorsOr(contributor?contributor(context):value({variables:{},files:new Map<string,DocumentObject>()}),languageData=>{
        const dictionary:DocumentObject={...context.variables,language,moduleDetails:context.module.authored,languageContributions:languageData.variables};
        return flatMapErrorsOr(renderFiles(template.files,sources,dictionary,functions,languageData.files,contributions,formats),files=>
            flatMapErrorsOr(flattenArrayOfErrorsOr(template.initialise.map(group=>
                flatMapErrorsOr(renderPath(group.whenMissing,dictionary,functions),whenMissing=>
                    mapErrorsOr(renderFiles(group.files,sources,dictionary,functions,new Map(),{},formats),files=>({whenMissing,files}))))),
                initialise=>validateTargets({files,initialise})));
    }));
}
/** Read each declared source at most once, without following linked path segments.
 * Kept separate from pure generation so memory and future remote adapters work. */
export async function acquireGenerationSources(files:LocalFileAccess,template:EffectiveTemplate):Promise<ErrorsOr<SourceFiles>>{
    const unique=new Map([...template.files,...template.initialise.flatMap(g=>g.files)].map(f=>[f.source,f]));
    const results:ErrorsOr<readonly [string,Uint8Array]>[]=[];
    for(const [source,spec] of unique)results.push(mapErrorsOr(await readTemplateBytes(files,spec.sourceBase,spec.sourcePath),bytes=>[source,bytes] as const));
    return mapErrorsOr(flattenArrayOfErrorsOr(results),entries=>new Map(entries));
}
