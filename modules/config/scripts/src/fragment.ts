import {compileGrep} from '@laoban/grep'
import type {GrepSpec} from '@laoban/grep'
import {compileObjectQuery} from '@laoban/jq-lite'
import type {JsonObject} from '@laoban/jq-lite'
import type {JsonValue} from '@laoban/template'
import {errors,value,mapErrorsOr} from '@laoban/errors'
import type {ErrorsOr} from '@laoban/errors'

export type LinksOrder=boolean|'reverse'
export type Scope='module'|'workspace'
export interface Guard {readonly value:JsonValue;readonly default?:JsonValue;readonly equals?:JsonValue}
export interface ProfilePartition {readonly slowFactor:number;readonly minimumMs:number;readonly maxSlowRunners?:number}
export interface StepOptions {
    readonly commandPartition?:boolean;readonly selectModules?:string;readonly profilePartition?:ProfilePartition
    readonly guard?:Guard;readonly osGuard?:string;readonly scope?:Scope;readonly directory?:string
    readonly linksOrder?:LinksOrder;readonly nativeLinksOrder?:LinksOrder;readonly make?:boolean;readonly stopOnError?:boolean;readonly singleton?:boolean;readonly status?:boolean;readonly quiet?:boolean
}
export type ReportExtraction = {readonly extractor:"grep";readonly extract:GrepSpec} | {readonly extractor:"jq";readonly extract:string}
export type FileResultDefinition = {readonly scope:Scope|"modules";readonly file:string;readonly clean?:{readonly file:string};readonly archive?:string;readonly optional?:boolean} & ReportExtraction
export type ResultDefinition = {readonly scope:Scope;readonly source:"execution"} | FileResultDefinition
export interface StepFragment {readonly result?:readonly ResultDefinition[];readonly command:string;readonly name?:string;readonly dependsOn?:readonly string[];readonly options:StepOptions}
export interface ScriptFragment {readonly description?:string;readonly hidden?:boolean;readonly requiresInit?:boolean;readonly defaults:StepOptions;readonly steps:readonly StepFragment[]}
export type ScriptFragments=Readonly<Record<string,ScriptFragment>>
export const mergeScriptFragments=(a:ScriptFragments,b:ScriptFragments):ScriptFragments=>
    Object.fromEntries([...new Set([...Object.keys(a),...Object.keys(b)])].map(name=>{
        const left=Object.hasOwn(a,name)?a[name]:undefined,right=Object.hasOwn(b,name)?b[name]:undefined
        return [name,!left?right!:!right?left:{...left,...right,defaults:{...left.defaults,...right.defaults},steps:[...left.steps,...right.steps]}]
    }))
type Obj={readonly [key:string]:JsonValue}
const isObject=(v:unknown):v is Obj=>v!==null&&typeof v==='object'&&!Array.isArray(v)
const parseFailureTag=Symbol('ParseFailure')
const isParseFailure=(error:unknown):error is Error=>error instanceof Error&&Object.hasOwn(error,parseFailureTag)
const fail=(path:string,message:string):never=>{throw Object.defineProperty(new Error(path+': '+message),parseFailureTag,{value:true})}
const object=(v:unknown,path:string):Obj=>isObject(v)?v:fail(path,'expected object')
const nonempty=(v:unknown,path:string):string=>typeof v==='string'&&v.trim()?v:fail(path,'expected non-empty string')
function rejectUnknown(o:Obj,known:readonly string[],path:string){
    for(const key of Object.keys(o))if(!known.includes(key))fail(path+'.'+key,'unknown or unsupported field')
}
function optional<T>(o:Obj,key:string,path:string,parse:(v:JsonValue,p:string)=>T):T|undefined {
    return Object.hasOwn(o,key)?parse(o[key]!,path+'.'+key):undefined
}
function guard(v:JsonValue,path:string):Guard {
    if(!isObject(v))return {value:v}
    rejectUnknown(v,['value','default','equals'],path)
    if(!Object.hasOwn(v,'value'))return fail(path+'.value','required field missing')
    return {value:v.value!,...(Object.hasOwn(v,'default')?{default:v.default!}:{}),...(Object.hasOwn(v,'equals')?{equals:v.equals!}:{})}
}
function parsed<T>(fn:()=>T):ErrorsOr<T>{try{return value(fn())}catch(e){if(isParseFailure(e))return errors(e.message);throw e}}
export const parseGuard=(v:JsonValue,path='guard'):ErrorsOr<Guard>=>parsed(()=>guard(v,path))
const boolKeys=['make','stopOnError','singleton','status','commandPartition','quiet'] as const
const optionKeys=['guard','osGuard','scope','directory','selectModules','profilePartition','linksOrder','nativeLinksOrder',...boolKeys]
function options(o:Obj,path:string):StepOptions {
    const selectModules=optional(o,'selectModules',path,nonempty);
    const g=optional(o,'guard',path,guard),osGuard=optional(o,'osGuard',path,nonempty),directory=optional(o,'directory',path,nonempty)
    const scope=optional(o,'scope',path,(v,p):Scope=>v==='module'||v==='workspace'?v:fail(p,'expected module or workspace'))
    const linksOrder=optional(o,'linksOrder',path,(v,p):LinksOrder=>typeof v==='boolean'||v==='reverse'?v:fail(p,'expected boolean or reverse'))
    const nativeLinksOrder=optional(o,'nativeLinksOrder',path,(v,p):LinksOrder=>typeof v==='boolean'||v==='reverse'?v:fail(p,'expected boolean or reverse'))
    const bools=Object.fromEntries(boolKeys.filter(k=>Object.hasOwn(o,k)).map(k=>[k,typeof o[k]==='boolean'?o[k]:fail(path+'.'+k,'expected boolean')]))
    const profilePartition=optional(o,'profilePartition',path,(v,p):ProfilePartition=>{
        const o=object(v,p);rejectUnknown(o,['slowFactor','minimumMs','maxSlowRunners'],p);
        const {slowFactor,minimumMs}=o;
        if(typeof slowFactor!=='number'||!Number.isFinite(slowFactor)||slowFactor<=1)return fail(p+'.slowFactor','expected number greater than one');
        if(typeof minimumMs!=='number'||!Number.isSafeInteger(minimumMs)||minimumMs<0)return fail(p+'.minimumMs','expected nonnegative integer');
        const maxSlowRunners=optional(o,'maxSlowRunners',p,(v,path)=>
            typeof v==='number'&&Number.isSafeInteger(v)&&v>=0?v:fail(path,'expected nonnegative integer'));
        return {slowFactor,minimumMs,...(maxSlowRunners===undefined?{}:{maxSlowRunners})};
    });
    return {...bools,...(selectModules===undefined?{}:{selectModules}),...(linksOrder===undefined?{}:{linksOrder}),...(nativeLinksOrder===undefined?{}:{nativeLinksOrder}),...(profilePartition?{profilePartition}:{}),...(g!==undefined?{guard:g}:{}),...(osGuard!==undefined?{osGuard}:{}),...(directory!==undefined?{directory}:{}),...(scope!==undefined?{scope}:{})}
}
/** Both report adapters return the same pure text-to-object contract. */
export function compileReportExtract(definition:ReportExtraction):ErrorsOr<(text:string)=>ErrorsOr<JsonObject>>{
    if(definition.extractor==='grep')return compileGrep(definition.extract);
    return mapErrorsOr(compileObjectQuery(definition.extract),query=>text=>{
        let json:JsonValue;
        try{json=JSON.parse(text);}
        catch(e){return errors('Invalid JSON report: '+String(e));}
        return query(json);
    });
}
/** Normalise and validate literal portable report paths after templating. */
export function portableReportPath(file:string):ErrorsOr<string>{
    if(file.includes('${'))return errors('Unresolved report path template: '+file);
    const normalized=file.replaceAll('\\','/');
    const parts=normalized.split('/');
    if(parts.some(part=>!part||part==='..'||(part!=='.'&&(!/^[^<>:"|?*\x00-\x1f]+$/.test(part)||/[.\s]$/.test(part)||/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part)))))
        return errors('expected a portable relative file path: '+file);
    const result=parts.filter(p=>p!=='.').join('/');
    return result?value(result):errors('expected a file, not a directory');
}
function results(v:JsonValue,path:string):ResultDefinition[]{
    return (Array.isArray(v)?v:[v]).map((entry,i)=>{
        const label=path+'['+i+']',o=object(entry,label),scope=o.scope;
        if(scope!=='workspace'&&scope!=='module'&&scope!=='modules')return fail(label+'.scope','expected workspace, module or modules');
        if(o.source==='execution'){
            rejectUnknown(o,['scope','source'],label);
            if(scope==='modules')return fail(label+'.scope','execution has only one target');
            return {scope,source:'execution'};
        }
        rejectUnknown(o,['scope','file','clean','archive','optional','extractor','extract'],label);
        if(o.extractor!=='grep'&&o.extractor!=='jq')return fail(label+'.extractor','expected grep or jq');
        const reportPath=(v:unknown,path:string)=>{
            const file=nonempty(v,path);
            if(!file.includes('${')){
                const checked=portableReportPath(file);
                if('errors' in checked)return fail(path,checked.errors.join('; '));
                return checked.value;
            }
            return file;
        };
        const file=reportPath(o.file,label+'.file');
        const clean=optional(o,'clean',label,(v,p)=>{const c=object(v,p);rejectUnknown(c,['file'],p);return {file:reportPath(c.file,p+'.file')}});
        if(clean&&!file.includes('${')&&!clean.file.includes('${')&&clean.file!==file)return fail(label+'.clean.file','must match report file');
        const archive=optional(o,'archive',label,reportPath);
        if(archive&&!archive.includes('${')&&!archive.startsWith('.laoban/results/'))return fail(label+'.archive','must be beneath .laoban/results');
        const optionalReport=optional(o,'optional',label,(v,p)=>typeof v==='boolean'?v:fail(p,'expected boolean'));
        const common={scope,file,...(clean?{clean}:{}),...(archive?{archive}:{}),...(optionalReport===undefined?{}:{optional:optionalReport})} as const;
        if(o.extractor==='jq'){
            const extract=nonempty(o.extract,label+'.extract');
            const result={...common,extractor:'jq' as const,extract};
            if(!extract.includes('${')){
                const compiled=compileReportExtract(result);
                if('errors' in compiled)return fail(label+'.extract',compiled.errors.join('; '));
            }
            return result;
        }
        // A pattern may itself be a module-specific template. Validate the
        // static field shape now and compile the rendered regex at planning.
        const extract=object(o.extract,label+'.extract');
        const staticSpec=Object.fromEntries(Object.entries(extract).map(([key,field])=>[
            key,isObject(field)&&typeof field.pattern==='string'&&field.pattern.includes('${')?{...field,pattern:''}:field]));
        const compiled=compileGrep(staticSpec);
        if('errors' in compiled)return fail(label+'.extract',compiled.errors.join('; '));
        return {...common,extractor:'grep',extract:extract as unknown as GrepSpec};
    });
}
function step(v:JsonValue,path:string):StepFragment {
    if(typeof v==='string')return {command:nonempty(v,path),options:{}}
    const o=object(v,path);rejectUnknown(o,['command','name','dependsOn','result',...optionKeys],path)
    const command=nonempty(o.command,path+'.command'),name=optional(o,'name',path,nonempty)
    const dependsOn=optional(o,'dependsOn',path,(v,p)=>Array.isArray(v)?v.map((x,i)=>nonempty(x,p+'['+i+']')):fail(p,'expected list of step names'))
    const result=optional(o,'result',path,results);
    return {command,options:options(o,path),...(result?{result}:{}),...(name===undefined?{}:{name}),...(dependsOn===undefined?{}:{dependsOn})}
}
function steps(v:JsonValue,path:string):StepFragment[]{return (Array.isArray(v)?v:[v]).map((s,i)=>step(s,path+'['+i+']'))}
function script(v:JsonValue,path:string):ScriptFragment {
    if(typeof v==='string'||Array.isArray(v))return {steps:steps(v,path),defaults:{}}
    const o=object(v,path);rejectUnknown(o,['description','script','requiresInit','hidden',...optionKeys],path)
    const description=optional(o,'description',path,nonempty)
    const booleanValue=(v:JsonValue,p:string)=>typeof v==='boolean'?v:fail(p,'expected boolean');
    const requiresInit=optional(o,'requiresInit',path,booleanValue),hidden=optional(o,'hidden',path,booleanValue)
    return {defaults:options(o,path),steps:optional(o,'script',path,steps)??[],...(description===undefined?{}:{description}),...(requiresInit===undefined?{}:{requiresInit}),...(hidden===undefined?{}:{hidden})}
}
export function parseScriptFragments(source:string,v:JsonValue):ErrorsOr<ScriptFragments>{
    return parsed(()=>Object.fromEntries(Object.entries(object(v,source+'.scripts')).map(([name,entry])=>
        [nonempty(name,source+'.scripts name'),script(entry,source+'.scripts.'+name)])))
}
