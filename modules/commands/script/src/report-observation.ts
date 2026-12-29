import {errors,value} from '@laoban/errors';
import type {ErrorsOr} from '@laoban/errors';
import {combineValidators} from '@laoban/validate';
import type {Validator} from '@laoban/validate';
import type {Observation,ProfileRecord,StatusRecord} from '@laoban/session';

type Fields=Readonly<Record<string,unknown>>;
const object=(v:unknown):v is Record<string,unknown>=>typeof v==='object'&&v!==null&&!Array.isArray(v);
const texts=(v:unknown):v is string[]=>Array.isArray(v)&&v.every(x=>typeof x==='string');
const numericMetrics=(v:unknown):v is Record<string,number>=>object(v)&&Object.values(v).every(x=>typeof x==='number'&&Number.isFinite(x));
const durationNs=(profile:unknown)=>object(profile)&&typeof profile.durationMs==='number'?Math.round(profile.durationMs*1e6):undefined;
const validDuration=(v:number|undefined)=>v!==undefined&&v>=0&&Number.isSafeInteger(v);

interface ReportFields {
    readonly status:unknown;
    readonly errors:unknown;
    readonly warnings:unknown;
    readonly metrics:unknown;
    readonly profile:unknown;
    readonly duration:number|undefined;
}
const invalidFields='invalid result observation fields';
const requirement=(valid:(f:ReportFields)=>boolean):Validator<ReportFields>=>
    ()=>f=>valid(f)?[]:[invalidFields];
const observationRules=combineValidators(
    requirement(f=>f.status===undefined||typeof f.status==='boolean'),
    requirement(f=>f.errors===undefined||texts(f.errors)),
    requirement(f=>f.warnings===undefined||texts(f.warnings)),
    requirement(f=>f.status!==true||!Array.isArray(f.errors)||f.errors.length===0),
    requirement(f=>f.profile===undefined||validDuration(f.duration)),
    requirement(f=>f.metrics===undefined||numericMetrics(f.metrics)),
    requirement(f=>f.status!==undefined||(f.metrics===undefined&&f.errors===undefined&&f.warnings===undefined))
)('report observation');

interface ValidatedFields {
    readonly status:boolean|undefined;
    readonly errors?:readonly string[];
    readonly warnings?:readonly string[];
    readonly metrics?:Readonly<Record<string,number>>;
    readonly duration:number|undefined;
}
interface ReportObservation {
    readonly status:StatusRecord|undefined;
    readonly profile:ProfileRecord|undefined;
    readonly output:string;
}
function statusObservation(f:ValidatedFields,common:Observation):StatusRecord|undefined{
    return f.status===undefined?undefined:{...common,succeeded:f.status,exitCode:null,errors:f.errors??[],warnings:f.warnings??[],
        ...(f.metrics===undefined?{}:{metrics:f.metrics})};
}

function reportOutput(f:ValidatedFields):string{
    return (f.status===undefined?'':f.status?'passed ':'failed ')+(f.duration===undefined?'':(f.duration/1e6)+'ms ')+
        (f.metrics===undefined?'':JSON.stringify(f.metrics))+'\n'+(f.errors?.length?f.errors.join('\n')+'\n':'');
}

/** Validate the whole extraction before constructing any observation. Invalid
 * fields retain one diagnostic regardless of the number of failed rules. */
export function reportObservation(raw:Fields,common:Observation):ErrorsOr<ReportObservation>{
    const fields:ReportFields={status:raw.status,errors:raw.errors,warnings:raw.warnings,metrics:raw.metrics,
        profile:raw.profile,duration:durationNs(raw.profile)};
    if(observationRules(fields).length)return errors(invalidFields);
    // Every field used below has been checked by the composed rules above.
    const f=fields as ValidatedFields;
    return value({status:statusObservation(f,common),
        profile:f.duration===undefined?undefined:{...common,durationNs:f.duration},output:reportOutput(f)});
}
