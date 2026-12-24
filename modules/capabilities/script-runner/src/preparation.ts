import {resolve} from 'node:path';
import {compileTextTemplate,defaultFunctions} from '@laoban/template';
import type {TemplateFunction} from '@laoban/template';
import {compileGuardDecision} from '@laoban/script-config';
import type {StepPolicy} from '@laoban/script-config';
import {flatMapErrorsOr,mapErrorsOr,value,errors} from '@laoban/errors';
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
export function resolveRequest(dictionary:DocumentObject,directory:string,policy:StepPolicy,source:string,functions=defaultFunctions):ErrorsOr<{command:string;directory:string}>{
    return flatMapErrorsOr(renderRequired(dictionary,source,functions),command=>mapErrorsOr(
        policy.directory===null?value(directory):renderRequired(dictionary,policy.directory,functions),
        path=>({command,directory:normalPath(resolve(directory,path))})));
}
