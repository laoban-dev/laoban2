import {compileTextTemplate,defaultFunctions} from '@laoban/template';
import type {PathOperations} from '@laoban/config-discovery';
import type {TemplateFunction} from '@laoban/template';
import {compileGuardDecision,portableReportPath,compileReportExtract} from '@laoban/script-config';
import type {StepPolicy,ResultDefinition,ReportExtraction} from '@laoban/script-config';
import {flatMapErrorsOr,mapErrorsOr,value,errors,flattenArrayOfErrorsOr} from '@laoban/errors';
import type {ErrorsOr} from '@laoban/errors';
import type {DocumentObject} from '@laoban/config-discovery';
import type {SkipReason} from './plan';
import {normalPath} from '@laoban/module-discovery';
const platformAliases=new Map([['win32','windows'],['mingw32','windows'],['darwin','macos']]);
export const normalPlatform=(platform:string)=>platformAliases.get(platform.toLowerCase())??platform.toLowerCase();
export function eligibility(platform:string,dictionary:DocumentObject,policy:StepPolicy,functions:ReadonlyMap<string,TemplateFunction>=defaultFunctions):ErrorsOr<SkipReason|undefined>{
    if(policy.osGuard!==null&&normalPlatform(policy.osGuard)!==normalPlatform(platform))return value('os-mismatch');
    return flatMapErrorsOr(compileGuardDecision(policy.guard,functions),evaluate=>mapErrorsOr(evaluate(dictionary),d=>d==='passed'?undefined:d));
}
export function renderRequired(dictionary:DocumentObject,source:string,functions=defaultFunctions):ErrorsOr<string>{
    return flatMapErrorsOr(compileTextTemplate(source,functions),evaluate=>
        flatMapErrorsOr(evaluate(dictionary),text=>text.trim()?value(text):errors('Template resolved to an empty command, directory or script name')));
}
export function resolveRequest(paths:Pick<PathOperations,'resolve'|'normalize'|'sep'>,dictionary:DocumentObject,directory:string,policy:StepPolicy,source:string,functions=defaultFunctions):ErrorsOr<{command:string;directory:string}>{
    return flatMapErrorsOr(renderRequired(dictionary,source,functions),command=>mapErrorsOr(
        policy.directory===null?value(directory):renderRequired(dictionary,policy.directory,functions),
        path=>({command,directory:normalPath(paths,paths.resolve(directory,path))})));
}

export type FileResultDefinition=Extract<ResultDefinition,{file:string}>;
/** Result paths and regex patterns share the normal template evaluator and
 * are rendered before any command is dispatched. No runtime interpolation. */
export function resolveReport(dictionary:DocumentObject,definition:FileResultDefinition,functions=defaultFunctions):ErrorsOr<FileResultDefinition>{
    const path=(template:string)=>flatMapErrorsOr(renderRequired(dictionary,template,functions),portableReportPath);
    const file=path(definition.file),clean=definition.clean?path(definition.clean.file):value(undefined),
        archive=definition.archive?path(definition.archive):value(undefined);
    const extract:ErrorsOr<ReportExtraction>=definition.extractor==='jq'
        ?mapErrorsOr(renderRequired(dictionary,definition.extract,functions),extract=>({extractor:'jq',extract}))
        :mapErrorsOr(flattenArrayOfErrorsOr(Object.entries(definition.extract).map(([key,field])=>
            mapErrorsOr(flatMapErrorsOr(compileTextTemplate(field.pattern,functions),evaluate=>evaluate(dictionary)),
                pattern=>[key,{...field,pattern}] as const))),entries=>({extractor:'grep',extract:Object.fromEntries(entries)}));
    return flatMapErrorsOr(flattenArrayOfErrorsOr([file,clean,archive]),paths=>{
        const [file,clean,archive]=paths;
        if(file===undefined)return errors('Missing report file');
        if(clean!==undefined&&clean!==file)return errors('clean.file must match report file');
        if(archive!==undefined&&!archive.startsWith('.laoban/results/'))return errors('archive must be beneath .laoban/results');
        return flatMapErrorsOr(extract,rendered=>
            mapErrorsOr(compileReportExtract(rendered),()=>({...definition,...rendered,file,
                ...(clean===undefined?{}:{clean:{file:clean}}),...(archive===undefined?{}:{archive})})));
    });
}
