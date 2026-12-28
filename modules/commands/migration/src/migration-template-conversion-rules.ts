import {isDocumentObject} from '@laoban/config-discovery';
import type {DocumentObject,DocumentValue,StructuredFileFormats} from '@laoban/config-discovery';
import {nonBlank} from '@laoban/module-discovery';
import {valueOrThrow} from '@laoban/errors';
import {portablePath} from '@laoban/template-config';
import {combineValidators} from '@laoban/validate';
import type {Validator} from '@laoban/validate';
import type {MigrationObservation} from './migration-convert';
import {sameObservation} from './migration-convert';
import {requestedSources,templateParentReference} from './migration-legacy-template-rules';
import type {TemplateEntry} from './migration-legacy-template-rules';
import {isRetiredLegacyPostProcessor,legacyPackageJsonPostProcessor} from './migration-post-processors';

export interface Layer {readonly source:string;readonly templated:boolean;readonly parse?:string}
export interface LegacyFile {readonly target:string;readonly layers:readonly Layer[];readonly sample:boolean;readonly packageJson:boolean}
export interface LegacyTemplate {
    readonly files:ReadonlyMap<string,LegacyFile>;
    readonly parents:readonly string[];
    readonly own:ReadonlySet<string>;
    readonly deleted:boolean;
}
export interface PlannedTemplateFile {readonly target:string;readonly bytes:Uint8Array;readonly previous?:Uint8Array}
export type ResolveTemplateReference=(base:string,ref:string)=>string;
export const parentOf=(p:string)=>p.includes('/')?p.slice(0,p.lastIndexOf('/')):'.';
export const sameTemplateBytes=(a:Uint8Array,b:Uint8Array)=>sameObservation({kind:'file',bytes:a},{kind:'file',bytes:b});

export function conversionParent(item:DocumentValue|undefined):string{
    const ref=templateParentReference(item);
    if(!nonBlank(ref))throw Error('Invalid template parent');
    return ref;
}
/** Called after acquiring the parent's effective files, as in V1 conversion. */
export function conversionParentDeletes(item:DocumentValue|undefined):readonly string[]{
    const deletes=isDocumentObject(item)?item.delete:undefined;
    if(deletes===undefined)return [];
    if(!Array.isArray(deletes)||!deletes.every(nonBlank))throw Error('Invalid parent delete declaration');
    return deletes;
}

const supported=new Set(['file','source','target','sample','directory','template','templated','mergeWithParent','postProcess']);
const templating=(d:DocumentObject)=>d.templated??d.template;
const validTemplating=(syntax:DocumentValue|undefined)=>syntax===undefined||syntax==='${}'||
    isDocumentObject(syntax)&&syntax.as==='${}'&&Object.keys(syntax).length===1;
const rule=(test:(d:DocumentObject)=>boolean,message:string):Validator<DocumentObject>=>
    target=>d=>test(d)?[]:[target+': '+message];
const fileRules=combineValidators(
    rule(d=>d.sample===undefined||typeof d.sample==='boolean','invalid sample flag'),
    rule(d=>validTemplating(templating(d)),'unsupported templating syntax')
);
function validateFileFields(target:string,d:DocumentObject):void{
    const first=fileRules(target)(d)[0];
    if(first!==undefined)throw Error(first);
}
function postAndMerge(target:string,raw:DocumentObject,formats:Pick<StructuredFileFormats,'has'>){
    const post=raw.postProcess,pkg=legacyPackageJsonPostProcessor(post),merge=raw.mergeWithParent;
    if(post!==undefined&&!pkg&&!isRetiredLegacyPostProcessor(post))throw Error(target+': unsupported post-processor '+String(post));
    if(pkg&&target!=='package.json')throw Error('packageJson post-processor requires package.json target');
    if(merge!==undefined&&(typeof merge!=='string'||!formats.has(merge)))throw Error(target+': unsupported merge format');
    return {pkg,merge,parse:pkg?'json':merge};
}
function layersFor(target:string,sources:readonly string[],raw:DocumentObject,previous:LegacyFile|undefined,
                   formats:Pick<StructuredFileFormats,'has'>,resolve:(ref:string)=>string):LegacyFile{
    const {pkg,merge,parse}=postAndMerge(target,raw,formats);
    const layers:Layer[]=[
        ...(pkg?.[1]?[{source:resolve(pkg[1]),templated:true,parse:'json'}]:[]),
        ...(parse&&merge&&previous?previous.layers.map(l=>({...l,parse})):[]),
        ...sources.map(source=>({source:resolve(source),templated:templating(raw)!==undefined,...(parse?{parse}:{})}))
    ];
    if(layers.length>1&&!parse)throw Error(target+': multiple sources require structured merge');
    // A packageJson base can also occur in the inherited layers; first wins.
    return {target,layers:layers.filter((l,i)=>layers.findIndex(x=>x.source===l.source)===i),
        sample:raw.sample===true,packageJson:!!pkg||!!(merge&&previous?.packageJson)};
}

export type ConvertedFileDeclaration={readonly kind:'file';readonly file:LegacyFile}|
    {readonly kind:'directory';readonly target:string;readonly warning:string};
/** Conversion is deliberately stricter than inventory. Validate in the
 * historical first-error order; skip empty directory declarations before
 * checking their irrelevant file fields. */
export function convertLegacyFileDeclaration(descriptor:string,doc:DocumentObject,{target:key,item:raw}:TemplateEntry,
                                             effective:ReadonlyMap<string,LegacyFile>,formats:Pick<StructuredFileFormats,'has'>,
                                             resolve:ResolveTemplateReference):ConvertedFileDeclaration{
    if(!isDocumentObject(raw))throw Error('Invalid legacy file declaration');
    const target=raw.target??key??raw.file;
    if(!nonBlank(target))throw Error('Missing target');
    valueOrThrow(portablePath(target,true));
    const unsupported=Object.keys(raw).find(k=>!supported.has(k));
    if(unsupported!==undefined)throw Error(target+': unsupported file field '+unsupported);
    if(raw.directory!==undefined){
        if(!isDocumentObject(raw.directory)||Object.keys(raw.directory).length)throw Error(target+': unsupported nested directory declaration');
        return {kind:'directory',target,warning:descriptor+': empty directory '+target+' needs manual review (V2 generates files only)'};
    }
    validateFileFields(target,raw);
    const {requested}=requestedSources(doc,raw,target);
    if(!requested.length||!requested.every(nonBlank))throw Error(target+': invalid source');
    const file=layersFor(target,requested,raw,effective.get(target),formats,ref=>resolve(parentOf(descriptor),ref));
    return {kind:'file',file};
}

export function selectTemplateInheritance(legacy:LegacyTemplate,cached:ReadonlyMap<string,LegacyTemplate>,registered:ReadonlyMap<string,string>){
    const parentPath=legacy.parents.length===1?legacy.parents[0]:undefined;
    const parent=parentPath&&!legacy.deleted&&[...legacy.own].every(t=>!cached.get(parentPath)!.files.has(t))?registered.get(parentPath):undefined;
    return {parent,selected:[...legacy.files.values()].filter(f=>!parent||legacy.own.has(f.target))};
}

/** Check all duplicate paths before checking file/parent collisions. */
export function validateTemplateOutputPaths(planned:readonly Pick<PlannedTemplateFile,'target'>[]):ReadonlySet<string>{
    const seen=new Set<string>();
    for(const p of planned){
        const key=p.target.toLowerCase();
        if(seen.has(key))throw Error('Conflicting template migration path: '+p.target);
        seen.add(key);
    }
    for(const key of seen){
        const parts=key.split('/');
        for(let i=1;i<parts.length;i++)if(seen.has(parts.slice(0,i).join('/')))throw Error('File/parent path collision: '+key);
    }
    return seen;
}

export type TemplateWriteAction='create'|'replace'|'unchanged';
export function templateWriteAction(p:PlannedTemplateFile,before:MigrationObservation,canReplace:boolean):TemplateWriteAction{
    if(before.kind==='missing')return 'create';
    if(before.kind==='file'&&sameTemplateBytes(before.bytes,p.bytes))return 'unchanged';
    if(before.kind==='file'&&p.previous!==undefined&&sameTemplateBytes(before.bytes,p.previous)){
        if(!canReplace)throw Error('Migration repair access is unavailable: '+p.target);
        return 'replace';
    }
    throw Error('Existing template differs; leaving it untouched: '+p.target);
}
