import {errors,value} from '@laoban/errors';
import type {ErrorsOr} from '@laoban/errors';

export const enforcementModes=['ignore','warning','ratchet','gate'] as const;
export type Enforcement=typeof enforcementModes[number];
export type RatchetOperation='initial'|'tighten'|'force';
export interface MetricDefinition {
    readonly direction:'lower'|'higher';
    readonly target:number;
    readonly kind:'count'|'number';
}
export type MetricValues=Readonly<Record<string,number>>;
export interface MetricSetting {
    readonly enforcement:Enforcement;
    readonly values?:MetricValues;
}
export interface MetricMeasurement {
    readonly values:MetricValues;
    /** Non-empty means acquisition did not establish a complete measurement. */
    readonly errors?:readonly string[];
}
type Families<T>=Readonly<Record<string,Readonly<Record<string,T>>>>;
export type MetricDefinitions=Families<MetricDefinition>;
export type MetricsConfig=Families<MetricSetting>;
export type MetricMeasurements=Families<MetricMeasurement>;

const object=(x:unknown):x is Record<string,unknown>=>typeof x==='object'&&x!==null&&!Array.isArray(x);
const own=<T>(record:Readonly<Record<string,T>>|undefined,key:string):T|undefined=>
    record&&Object.hasOwn(record,key)?record[key]:undefined;
const validValue=(def:MetricDefinition,x:unknown):x is number=>typeof x==='number'&&Number.isFinite(x)&&
    (def.kind==='number'||Number.isSafeInteger(x)&&x>=0);
const better=(def:MetricDefinition,actual:number,limit:number)=>def.direction==='lower'?actual<limit:actual>limit;
const within=(def:MetricDefinition,actual:number,limit:number)=>actual===limit||better(def,actual,limit);

/** Configuration is data, not a second definition of a metric. Unknown
 * families/policies, modes and malformed limits are errors (even if ignored). */
export function parseMetricsConfig(raw:unknown,definitions:MetricDefinitions):ErrorsOr<MetricsConfig>{
    if(!object(raw))return errors('metrics.yaml: expected metric families');
    const problems:string[]=[];
    const families:[string,Readonly<Record<string,MetricSetting>>][]=[];
    for(const [family,metrics] of Object.entries(raw)){
        const registered=own(definitions,family);
        if(!registered||!object(metrics)){problems.push('metrics.yaml: expected known metric family '+family);continue;}
        const settings:[string,MetricSetting][]=[];
        for(const [metric,setting] of Object.entries(metrics)){
            const label=family+'.'+metric,def=own(registered,metric);
            if(!def||!object(setting)){problems.push(label+': expected known metric configuration');continue;}
            const mode=setting.enforcement;
            if(!enforcementModes.includes(mode as Enforcement)){problems.push(label+': expected enforcement '+enforcementModes.join(', '));continue;}
            for(const key of Object.keys(setting))if(key!=='enforcement'&&key!=='values')problems.push(label+': unknown field '+key);
            let baseline:MetricValues|undefined;
            if(Object.hasOwn(setting,'values')){
                const v=setting.values;
                if(mode!=='ratchet')problems.push(label+': values are only for ratchet enforcement');
                if(!object(v)||!Object.entries(v).every(([scope,n])=>scope.trim()&&validValue(def,n)))
                    problems.push(label+': expected valid numeric values by scope');
                else baseline=v as MetricValues;
            }
            settings.push([metric,{enforcement:mode as Enforcement,...(baseline===undefined?{}:{values:baseline})}]);
        }
        families.push([family,Object.fromEntries(settings)]);
    }
    return problems.length?errors(...problems):value(Object.fromEntries(families));
}
export interface MetricReference {readonly family:string;readonly metric:string;readonly setting:MetricSetting}
export const configuredMetrics=(config:MetricsConfig):MetricReference[]=>Object.entries(config).flatMap(([family,group])=>
    Object.entries(group).map(([metric,setting])=>({family,metric,setting})));
export interface MetricDecision {
    readonly family:string;
    readonly metric:string;
    readonly enforcement:Enforcement;
    readonly scope?:string;
    readonly actual?:number;
    readonly limit?:number;
    readonly target:number;
    readonly status:'pass'|'warning'|'error';
    readonly reason?:string;
}
const pathFor=(family:string,metric:string)=>family+'.'+metric;
function measurementProblems(def:MetricDefinition,setting:MetricSetting,m:MetricMeasurement|undefined):string[]{
    if(!m)return ['measurement missing'];
    const problems=[...m.errors??[]];
    if(!object(m.values)||!Object.keys(m.values).length||
        !Object.entries(m.values).every(([scope,n])=>scope.trim()&&validValue(def,n)))
        return [...problems,'invalid or empty measurement'];
    for(const scope of Object.keys(setting.values??{}))if(!Object.hasOwn(m.values,scope))
        problems.push('measurement missing baseline scope '+scope);
    return problems;
}
export function evaluateMetrics(config:MetricsConfig,definitions:MetricDefinitions,measurements:MetricMeasurements):MetricDecision[]{
    return configuredMetrics(config).flatMap(({family,metric,setting}):MetricDecision[]=>{
        const enforcement=setting.enforcement;
        if(enforcement==='ignore')return [];
        const def=definitions[family]![metric]!,m=own(own(measurements,family),metric);
        const base={family,metric,enforcement,target:def.target};
        const problems=measurementProblems(def,setting,m);
        if(enforcement==='ratchet'&&setting.values===undefined)
            problems.push('ratchet uninitialised; run laoban admin metrics ratchet --initial');
        if(problems.length)return problems.map(reason=>({...base,status:enforcement==='warning'?'warning':'error',reason}));
        return Object.entries(m!.values).map(([scope,actual])=>{
            // An unseen scope of an initialised ratchet starts at the target, not an unlimited budget.
            const limit=enforcement==='ratchet'?(own(setting.values,scope)??def.target):def.target;
            const status=enforcement==='ratchet'&&!within(def,actual,limit)?'error':
                within(def,actual,def.target)?'pass':enforcement==='gate'?'error':'warning';
            return {...base,scope,actual,limit,status};
        });
    });
}
export function metricDecisionMessage(d:MetricDecision):string{
    const label=pathFor(d.family,d.metric)+(d.scope===undefined?'':' ['+d.scope+']');
    return label+': '+(d.reason??('actual '+d.actual+', limit '+d.limit+', target '+d.target));
}
export interface RatchetChange {
    readonly family:string;
    readonly metric:string;
    readonly scope:string;
    readonly previous?:number;
    readonly next:number;
    readonly regression:boolean;
}
export interface RatchetUpdate {readonly config:MetricsConfig;readonly changes:readonly RatchetChange[]}
/** Validate every target before returning any new configuration. Never mutate
 * the input, relax a baseline on tighten, or treat a missing scope as zero. */
export function updateRatchets(config:MetricsConfig,definitions:MetricDefinitions,measurements:MetricMeasurements,
                               operation:RatchetOperation):ErrorsOr<RatchetUpdate>{
    const changes:RatchetChange[]=[],problems:string[]=[];
    const entries=Object.entries(config).map(([family,metrics])=>[family,Object.fromEntries(Object.entries(metrics).map(([metric,setting])=>{
        if(setting.enforcement!=='ratchet'||operation==='initial'&&setting.values!==undefined)return [metric,setting];
        const def=definitions[family]![metric]!,m=own(own(measurements,family),metric),label=pathFor(family,metric);
        if(operation==='tighten'&&setting.values===undefined)problems.push(label+': initialise first with --initial');
        const failed=measurementProblems(def,setting,m);
        if(failed.length){problems.push(...failed.map(p=>label+': '+p));return [metric,setting];}
        const values=Object.fromEntries(Object.entries(m!.values).map(([scope,actual])=>{
            const previous=own(setting.values,scope);
            const limit=previous??def.target;
            const next=operation==='tighten'&&!within(def,actual,limit)?limit:actual;
            if(previous!==next){
                const regression=setting.values!==undefined&&!within(def,next,limit);
                changes.push({family,metric,scope,...(previous===undefined?{}:{previous}),next,regression});
            }
            return [scope,next];
        }));
        return [metric,{...setting,values}];
    }))] as const);
    return problems.length?errors(...problems):value({config:Object.fromEntries(entries),changes});
}
