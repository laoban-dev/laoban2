import {errors,flatMapErrorsOr,isErrors,mapErrorsOr,value} from '@laoban/errors';
import type {ErrorsOr} from '@laoban/errors';
import {compileSelection} from '@laoban/module-discovery';
import type {ModuleSelection,SelectionOptions} from '@laoban/module-discovery';
import type {ListingPresentationOptions} from '@laoban/command-support';
import {parseWorkerOverride} from '@laoban/runtime-config';
import {releaseVersion} from '@laoban/script-config';
import {resolveInvocationIntent} from '@laoban/script-runner';
import type {InvocationIntent,ScriptRequest} from '@laoban/script-runner';
import {combineValidators} from '@laoban/validate';
import type {Validator} from '@laoban/validate';
import {isRecoveryScript} from './publication-recovery';
import type {RecoveryScript} from './publication-recovery';

export interface ScriptOptions extends SelectionOptions,ListingPresentationOptions {
    local?:boolean;worker?:boolean;runtimeConfig?:string;all?:boolean;dryRun?:boolean;full?:boolean;plan?:string;generationalPlan?:boolean;reduction?:boolean;showCommand?:boolean;verbose?:boolean;workers?:string;make?:boolean;build?:boolean;failing?:boolean;linksOrder?:string;version?:string;session?:string;recover?:boolean;
}

export interface InvocationRequest {
    readonly intent:InvocationIntent;
    readonly override:number|undefined;
    readonly selection:ModuleSelection;
    readonly verification:boolean;
    readonly requestedVersion:string|undefined;
    readonly recoveryScript:RecoveryScript|undefined;
}

const rejectWhen=<T>(invalid:(input:T)=>boolean,message:string):Validator<T>=>
    ()=>input=>invalid(input)?[message]:[];
const named=(request:ScriptRequest)=>'name' in request?request.name:undefined;
const recoveryName=(request:ScriptRequest)=>{const name=named(request);return isRecoveryScript(name)?name:undefined;};
const planningModes=(o:ScriptOptions)=>[o.dryRun,o.plan!==undefined,o.generationalPlan].filter(Boolean).length;
const recoveryPreview=(o:ScriptOptions)=>!!(planningModes(o)||o.worker||o.json||o.full||o.failing);

export function recoveryInspectionSession(request:ScriptRequest,args:readonly string[],options:ScriptOptions):ErrorsOr<string>{
    const session=options.session;
    return named(request)!=='publish'||!session||args.length>0||recoveryPreview(options)
        ?errors('Use laoban publish --recover --session <original-session-id> for read-only recovery inspection.')
        :value(session);
}

interface RequestRules {readonly options:ScriptOptions;readonly recoveryScript:RecoveryScript|undefined;readonly verification:boolean}
const initialRules=combineValidators(
    rejectWhen(({options:o}:RequestRules)=>o.plan!==undefined&&!['expanded','normalised','normalized'].includes(o.plan),'Expected --plan expanded or normalised'),
    rejectWhen(({options:o}:RequestRules)=>planningModes(o)>1,'Choose one planning mode'),
    rejectWhen(({options:o,recoveryScript}:RequestRules)=>o.session!==undefined&&!recoveryScript,'--session is only for publishPackages or tagRelease recovery')
)('invocation');
const presentationRules=combineValidators(
    rejectWhen(({options:o,verification}:RequestRules)=>!!o.full&&!o.dryRun&&!verification,'--full requires --dry-run'),
    rejectWhen(({options:o,verification}:RequestRules)=>!!o.json&&!o.plan&&!o.generationalPlan&&!o.dryRun&&!verification,'--json requires a planning mode')
)('invocation');

function compileSelectionAndWorkers(options:ScriptOptions):ErrorsOr<Pick<InvocationRequest,'override'|'selection'>>{
    return flatMapErrorsOr(parseWorkerOverride(options.workers),override=>
        mapErrorsOr(compileSelection(options),selection=>({override,selection})));
}

/** Compile only request data. Keep version, presentation, intent and selection
 * diagnostics in their existing order, before acquiring workspace knowledge. */
export function compileInvocationRequest(request:ScriptRequest,args:readonly string[],options:ScriptOptions):ErrorsOr<InvocationRequest>{
    const recoveryScript=recoveryName(request),verification=named(request)==='verifyPublish';
    const ruleInput={options,recoveryScript,verification};
    const initial=initialRules(ruleInput)[0];
    if(initial!==undefined)return errors(initial);
    const version=verification&&args[0]!==undefined?releaseVersion(args[0]):value(undefined);
    if(isErrors(version))return version;
    const presentation=presentationRules(ruleInput)[0];
    if(presentation!==undefined)return errors(presentation);
    const intent=resolveInvocationIntent(options);
    if(isErrors(intent))return intent;
    if(intent.value.mode==='failing'&&!('name' in request))return errors('--failing requires a named script');
    return mapErrorsOr(compileSelectionAndWorkers(options),selection=>({...selection,intent:intent.value,
        verification,recoveryScript,requestedVersion:version.value}));
}
