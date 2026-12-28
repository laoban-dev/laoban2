import {isDocumentObject} from '@laoban/config-discovery';
import type {DocumentObject,DocumentValue} from '@laoban/config-discovery';
import {nonBlank} from '@laoban/module-discovery';
import {combineValidators,validateMap} from '@laoban/validate';
import type {Validator} from '@laoban/validate';
import {migrationFindings} from './migration-evidence';
import type {MigrationDiagnostic} from './migration-evidence';
import {isRetiredLegacyPostProcessor,legacyPackageJsonPostProcessor} from './migration-post-processors';

type Value=DocumentValue|undefined;
export type TemplateEntry={readonly item:DocumentValue;readonly target:string|undefined};
const asList=(value:Value):readonly Value[]=>Array.isArray(value)?value:[value];
export const templateParents=(doc:DocumentObject):readonly Value[]=>doc.parent===undefined?[]:asList(doc.parent);
const invalid=(path:string,message:string):MigrationDiagnostic=>({severity:'error',code:'invalid-legacy-template',path,message});
const warning=(path:string,code:string,message:string):MigrationDiagnostic=>({severity:'warning',code,path,message});

/** Independent header checks; the valid portions remain inspectable. */
const filesRule:Validator<DocumentObject>=()=>doc=>Array.isArray(doc.files)||isDocumentObject(doc.files)?[]:['files must be an array or object'];
const prefixRule:Validator<DocumentObject>=()=>doc=>doc.defaultSrcPrefix===undefined||nonBlank(doc.defaultSrcPrefix)?[]:['defaultSrcPrefix must be a non-empty path'];
const headerRules=combineValidators(filesRule,prefixRule);
export function declaredTemplateEntries(doc:DocumentObject):readonly TemplateEntry[]|undefined{
    const files=doc.files;
    return Array.isArray(files)?files.map(item=>({item,target:undefined})):
        isDocumentObject(files)?Object.entries(files).map(([target,item])=>({item,target})):undefined;
}
export function templateEntries(path:string,doc:DocumentObject){
    return {entries:declaredTemplateEntries(doc)??[],diagnostics:migrationFindings('invalid-legacy-template',path,validateMap<DocumentObject,void>(path,headerRules)(doc,()=>undefined))};
}

export const templateParentReference=(item:Value)=>typeof item==='string'?item:isDocumentObject(item)?item.src:undefined;
export function templateParent(path:string,item:Value):{reference?:string;diagnostics:readonly MigrationDiagnostic[]}{
    const reference=templateParentReference(item);
    if(!nonBlank(reference))return {diagnostics:[invalid(path,'Invalid template parent')]};
    const malformedDelete=isDocumentObject(item)&&item.delete!==undefined&&(!Array.isArray(item.delete)||!item.delete.every(nonBlank));
    return {reference,diagnostics:malformedDelete?[invalid(path,'Template parent delete must be an array of filenames')]:[]};
}

const targetRule:Validator<DocumentObject>=()=>item=>item.target===undefined||nonBlank(item.target)?[]:['Expected non-empty target'];
const directoryRule:Validator<DocumentObject>=()=>item=>item.directory===undefined||isDocumentObject(item.directory)?[]:['Invalid directory declaration'];
const entryRules=combineValidators(targetRule,directoryRule);
type FileEvidence =
    | {readonly kind:'skip';readonly diagnostics:readonly MigrationDiagnostic[]}
    | {readonly kind:'sources';readonly diagnostics:readonly MigrationDiagnostic[];readonly requested:readonly Value[];
        readonly explicit:boolean;readonly postProcessorInput?:string};

function directoryFindings(path:string,item:DocumentObject,name:Value):MigrationDiagnostic[]{
    return isDocumentObject(item.directory)&&Object.keys(item.directory).length?
        [warning(path,'unsupported-template-directory','Nested directory declaration needs review: '+name)]:[];
}
function templatingFindings(path:string,item:DocumentObject,name:Value):MigrationDiagnostic[]{
    const syntaxValue=item.templated??item.template;
    const syntax=isDocumentObject(syntaxValue)?syntaxValue.as:syntaxValue;
    return syntax!==undefined&&syntax!=='${}'?[warning(path,'unsupported-templating','Legacy templating needs review for '+name)]:[];
}
function postProcessor(path:string,processor:Value,name:Value):{input?:string;diagnostics:MigrationDiagnostic[]}{
    if(processor===undefined||isRetiredLegacyPostProcessor(processor))return {diagnostics:[]};
    const post=legacyPackageJsonPostProcessor(processor);
    if(post)return {diagnostics:[],...(post[1]?{input:post[1]}:{})};
    const kind=typeof processor==='string'?/^[A-Za-z][A-Za-z0-9_-]*(?=\()/.exec(processor)?.[0]:undefined;
    return {diagnostics:[warning(path,'unsupported-post-processor','Legacy post-processor'+(kind?' '+kind:'')+' needs review for '+name)]};
}
export function requestedSources(doc:DocumentObject,item:DocumentObject,target:string|undefined){
    const explicit=item.file??item.source;
    const defaultSource=nonBlank(doc.defaultSrcPrefix)&&target!==undefined?doc.defaultSrcPrefix.replace(/\/$/,'')+'/'+target:target;
    return {explicit:explicit!==undefined,requested:asList(explicit??defaultSource)};
}

/** Interpretation is pure. A malformed target does not suppress other useful
 * evidence; malformed array entries and directory declarations have no sources. */
export function templateFile(path:string,doc:DocumentObject,{item,target}:TemplateEntry):FileEvidence{
    if(!isDocumentObject(item)||(target===undefined&&!nonBlank(item.file)))
        return {kind:'skip',diagnostics:[invalid(path,'Expected file object with non-empty file')]};
    const diagnostics=migrationFindings('invalid-legacy-template',path,validateMap<DocumentObject,void>(path,entryRules)(item,()=>undefined));
    const name=target??item.file;
    if(item.directory!==undefined)return {kind:'skip',diagnostics:[...diagnostics,...directoryFindings(path,item,name)]};
    const post=postProcessor(path,item.postProcess,name);
    return {kind:'sources',diagnostics:[...diagnostics,...templatingFindings(path,item,name),...post.diagnostics],
        ...requestedSources(doc,item,target),...(post.input===undefined?{}:{postProcessorInput:post.input})};
}
