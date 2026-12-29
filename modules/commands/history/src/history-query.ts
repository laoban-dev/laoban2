import {compileSelection} from '@laoban/module-discovery';
import type {ModuleSelection,SelectionOptions} from '@laoban/module-discovery';
import {errors,flatMapErrorsOr,mapErrorsOr,value} from '@laoban/errors';
import type {ErrorsOr} from '@laoban/errors';
import {validObservationSession} from '@laoban/session';
import type {ProfileSort} from '@laoban/session';
import type {ListingPresentationOptions} from '@laoban/command-support';
import {combineValidators} from '@laoban/validate';
import type {Validator} from '@laoban/validate';

export interface HistoryOptions extends SelectionOptions,ListingPresentationOptions {
    readonly script?:string;
    readonly invocation?:string;
    readonly session?:string;
    readonly full?:boolean;
    readonly criticalPath?:boolean;
    readonly timeline?:boolean;
    readonly operation?:string;
    readonly failed?:boolean;
    readonly last?:string;
    readonly successful?:boolean;
    readonly sort?:string;
    readonly compare?:boolean;
    readonly against?:string;
}
export type HistoryDetail='status'|'profile'|'metrics';
export interface HistoryQuery {readonly selection:ModuleSelection;readonly count:number;readonly order:ProfileSort}
interface QueryInput {readonly detail:HistoryDetail;readonly options:HistoryOptions}

const hasModuleSelectors=(o:HistoryOptions)=>o.module!==undefined||o.component!==undefined||o.project!==undefined;
const hasWorkspaceSelectors=(o:HistoryOptions)=>hasModuleSelectors(o)||o.folder!==undefined;
const hasProfileWindow=(o:HistoryOptions)=>o.last!==undefined||o.sort!==undefined;

const rejectWhen=<T>(invalid:(input:T)=>boolean,message:string):Validator<T>=>
    ()=>input=>invalid(input)?[message]:[];

const invalidOperation=({detail,options:o}:QueryInput)=>o.operation!==undefined&&
    (detail!=='profile'||o.operation!=='git'||!!o.timeline||!!o.criticalPath||hasProfileWindow(o)||!!o.successful||hasModuleSelectors(o));
const invalidTimeline=({detail,options:o}:QueryInput)=>!!o.timeline&&
    (detail!=='profile'||!!o.criticalPath||hasProfileWindow(o)||hasWorkspaceSelectors(o));
const invalidCriticalPath=({detail,options:o}:QueryInput)=>!!o.criticalPath&&
    (detail!=='profile'||!!o.full||hasProfileWindow(o)||hasWorkspaceSelectors(o));
const invalidAgainst=({options:o}:QueryInput)=>o.against!==undefined&&(!o.compare||!validObservationSession(o.against));
const invalidComparison=({detail,options:o}:QueryInput)=>!!o.compare&&
    (detail!=='metrics'||o.script!==undefined&&!['qualityCheck','releasePreflight'].includes(o.script)||
        hasWorkspaceSelectors(o)||o.invocation!==undefined);

// Independent mode constraints; declaration order is the existing CLI diagnostic priority.
const modeRules=combineValidators(
    rejectWhen(invalidOperation,'--operation git supports --script, --session, --invocation, --folder, --full and --json; it cannot attribute workspace commands to individual modules'),
    rejectWhen(invalidTimeline,'--timeline requires complete workspace intervals; use --script, --session, --invocation, --successful or --full (not --critical-path, --last, --sort or module selectors)'),
    rejectWhen(invalidCriticalPath,'--critical-path requires an unfiltered module graph; use --script, --session, --invocation or --successful (not --full, --last, --sort or module selectors)'),
    rejectWhen(invalidAgainst,'--against needs --compare and a valid earlier session identifier'),
    rejectWhen(invalidComparison,'--compare requires whole-workspace quality history; use --script qualityCheck or releasePreflight and optionally --session / --against')
)('history');

const positiveCount=(text:string)=>/^\d+$/.test(text)&&Number.isSafeInteger(Number(text))&&Number(text)>0;
const parameterRules=combineValidators(
    rejectWhen(({options:o}:QueryInput)=>o.session!==undefined&&!validObservationSession(o.session),'Invalid session identifier'),
    rejectWhen(({detail,options:o}:QueryInput)=>detail==='profile'&&o.last!==undefined&&!positiveCount(o.last),'Expected a positive integer for --last')
)('history');
const profileOrders:readonly ProfileSort[]=['directory','last','mean','min','max'];

function queryParameters(input:QueryInput):ErrorsOr<Pick<HistoryQuery,'count'|'order'>>{
    const first=parameterRules(input)[0];
    if(first!==undefined)return errors(first);
    const {detail,options}=input;
    const count=detail==='profile'&&options.last!==undefined?Number(options.last):10;
    const requested=detail==='profile'?(options.sort??'directory'):'directory';
    const order=profileOrders.find(o=>o===requested);
    return order===undefined?errors('Expected directory, last, mean, min or max for --sort'):value({count,order});
}

/** Mode errors precede selector errors, which precede scalar parameter errors.
 * The CLI reports the first rule failure; selector compilation retains all its diagnostics. */
export function compileHistoryQuery(detail:HistoryDetail,options:HistoryOptions):ErrorsOr<HistoryQuery>{
    const input={detail,options};
    const first=modeRules(input)[0];
    if(first!==undefined)return errors(first);
    return flatMapErrorsOr(compileSelection(options),selection=>
        mapErrorsOr(queryParameters(input),parameters=>({selection,...parameters})));
}
