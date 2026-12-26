import {compileValueTemplate,defaultFunctions} from '@laoban/template'
import type {TemplateFunction} from '@laoban/template'
import {errors,value,isErrors,flattenArrayOfErrorsOr,mapErrorsOr} from '@laoban/errors'
import type {ErrorsOr} from '@laoban/errors'
import {buildGraph} from '@laoban/graph'
import {cyclicComponents} from '@laoban/topological-sort'
import type {Guard,Scope,ScriptFragment,ScriptFragments,StepOptions,ResultDefinition,ProfilePartition,LinksOrder} from './fragment'
import {compileGuard} from './guard'

export type ExecutorSyntax=ReadonlyMap<string,{scope:Scope;executor:string}>
export function executorSyntax(registered:readonly string[]=[]):ErrorsOr<ExecutorSyntax>{
    const invalid=registered.filter(n=>!(/^[a-z][a-z0-9_-]+$/.test(n))||n==='script'||n==='global')
    if(invalid.length)return errors(...invalid.map(n=>'Invalid or reserved executor name: '+n))
    const map=new Map<string,{scope:Scope;executor:string}>(['shell','file',...registered].map(n=>[n,{scope:'module',executor:n}]))
    map.set('global',{scope:'workspace',executor:'shell'});return value(map)
}
export const standardExecutorSyntax:ExecutorSyntax=new Map([['shell',{scope:'module',executor:'shell'}],['file',{scope:'module',executor:'file'}],['global',{scope:'workspace',executor:'shell'}],['npm-prepare',{scope:'module',executor:'npm-prepare'}],['npm-publish',{scope:'module',executor:'npm-publish'}],['npm-verify',{scope:'module',executor:'npm-verify'}]])
export type StepAction={scope:Scope;executor:string;command:string}|{script:string}
export interface StepPolicy {nativeLinksOrder?:LinksOrder;commandPartition?:boolean;selectModules?:string;profilePartition?:ProfilePartition;guard:Guard;osGuard:string|null;directory:string|null;linksOrder:LinksOrder;make:boolean;stopOnError:boolean;singleton:boolean|null;status:boolean;quiet?:boolean}
export interface Step {result?:readonly ResultDefinition[];id:number;name:string|null;action:StepAction;dependsOn:number[];policy:StepPolicy}
export interface Script {description:string;requiresInit:boolean;steps:readonly [Step,...Step[]]}
export type Scripts=Readonly<Record<string,Script>>
function action(syntax:ExecutorSyntax,opts:StepOptions,local:StepOptions,command:string):ErrorsOr<StepAction>{
    if(command.startsWith('script:')){
        if(local.scope!==undefined)return errors('a script reference cannot override scope; referenced steps own their scope')
        const body=command.slice(7);return body.trim()?value({script:body}):errors('empty command or reference')
    }
    const colon=command.indexOf(':'),prefix=colon<0?undefined:syntax.get(command.slice(0,colon))
    const body=prefix?command.slice(colon+1):command
    return body.trim()?value({scope:opts.scope??prefix?.scope??'module',executor:prefix?.executor??'shell',command:body}):errors('empty command or reference')
}
const duplicates=(fragment:ScriptFragment)=>{const seen=new Set<string>(),dups=new Set<string>();for(const step of fragment.steps)if(step.name!==undefined){if(seen.has(step.name))dups.add(step.name);seen.add(step.name)}return [...dups].sort()}
const context=<T>(prefix:string,result:ErrorsOr<T>):ErrorsOr<T>=>isErrors(result)?{...result,errors:result.errors.map(e=>prefix+': '+e)}:result
export function validateScriptFragments(syntax:ExecutorSyntax,fragments:ScriptFragments,functions:ReadonlyMap<string,TemplateFunction>=defaultFunctions):ErrorsOr<void>{
    const checks:ErrorsOr<unknown>[]=[]
    for(const [name,fragment] of Object.entries(fragments)){
        const dups=duplicates(fragment);if(dups.length)checks.push(errors(name+'.script: duplicate step names: '+dups.join(', ')))
        if(fragment.defaults.selectModules!==undefined)checks.push(context(name+'.selectModules',compileValueTemplate(fragment.defaults.selectModules,functions)))
        if(fragment.defaults.guard)checks.push(context(name+'.guard',compileGuard(fragment.defaults.guard,functions)))
        fragment.steps.forEach((step,i)=>{
            const label=name+'.script['+i+']'
            checks.push(context(label+'.command',action(syntax,{...fragment.defaults,...step.options},step.options,step.command)))
            if(step.options.selectModules!==undefined)checks.push(context(label+'.selectModules',compileValueTemplate(step.options.selectModules,functions)))
            if(step.options.guard)checks.push(context(label+'.guard',compileGuard(step.options.guard,functions)))
        })
    }
    return mapErrorsOr(flattenArrayOfErrorsOr(checks),()=>undefined)
}
function policy(o:StepOptions):StepPolicy{
    return {guard:o.guard??{value:true},osGuard:o.osGuard??null,directory:o.directory??null,linksOrder:o.linksOrder??false,make:o.make??false,stopOnError:o.stopOnError??true,singleton:o.singleton??null,status:o.status??false,...(o.quiet?{quiet:true}:{}),...(o.commandPartition===undefined?{}:{commandPartition:o.commandPartition}),...(o.nativeLinksOrder===undefined?{}:{nativeLinksOrder:o.nativeLinksOrder}),...(o.selectModules===undefined?{}:{selectModules:o.selectModules}),...(o.profilePartition?{profilePartition:o.profilePartition}:{})}
}
export function resolveScript(syntax:ExecutorSyntax,name:string,fragment:ScriptFragment):ErrorsOr<Script>{
    if(!fragment.description?.trim())return errors(name+'.description: expected a non-empty description')
    if(!fragment.steps.length)return errors(name+'.script: expected at least one step')
    const dups=duplicates(fragment);if(dups.length)return errors(name+'.script: duplicate step names: '+dups.join(', '))
    const names=new Map(fragment.steps.flatMap((step,i)=>step.name===undefined?[]:[[step.name,i+1] as const]))
    const steps=flattenArrayOfErrorsOr(fragment.steps.map((step,i):ErrorsOr<Step>=>{
        const opts={...fragment.defaults,...step.options},label=name+'.script['+i+']'
        const a=context(label+'.command',action(syntax,opts,step.options,step.command));if(isErrors(a))return a
        if(step.result?.length&&('script' in a.value||step.result.some(r=>r.scope!==('scope' in a.value?a.value.scope:null)&&!(r.scope==='modules'&&('scope' in a.value?a.value.scope:null)==='workspace'))))
            return errors(label+'.result: scope must match command (modules requires workspace command)');
        if(opts.selectModules!==undefined&&('script' in a.value||a.value.scope!=='workspace'))
            return errors(label+'.selectModules: requires a workspace command');
        if(opts.profilePartition&&('script' in a.value||a.value.scope!=='workspace'||opts.singleton||step.result?.some(r=>'file' in r&&r.scope!=='modules')))
            return errors(label+'.profilePartition: requires a non-singleton workspace command with only module file reports');
        if(opts.commandPartition&&('script' in a.value||a.value.scope!=='workspace'||opts.singleton||step.result?.some(r=>'file' in r&&r.scope!=='modules')))
            return errors(label+'.commandPartition: requires a non-singleton workspace command with only module file reports');
        if(opts.nativeLinksOrder&&(!opts.commandPartition||'script' in a.value||a.value.scope!=='workspace'))
            return errors(label+'.nativeLinksOrder: requires commandPartition on a workspace command');
        const refs=step.dependsOn===undefined?Array.from({length:i},(_,j)=>j+1):step.dependsOn.map(n=>names.get(n))
        if(refs.some(n=>n===undefined))return errors(label+'.dependsOn: unknown step '+step.dependsOn!.filter(n=>!names.has(n)).join(', '))
        return value({id:i+1,name:step.name??null,action:a.value,dependsOn:[...new Set(refs as number[])],policy:policy(opts),...(step.result?.length?{result:step.result}:{})})
    }))
    if(isErrors(steps))return steps
    const graph=buildGraph(steps.value.map(s=>[String(s.id),s] as const),steps.value.flatMap(s=>s.dependsOn.map(d=>[String(s.id),String(d),true] as const)))
    if(isErrors(graph))return graph
    const cycles=cyclicComponents(graph.value)
    if(cycles.length)return errors(name+'.script: cyclic step prerequisites: '+JSON.stringify(cycles))
    const [first,...rest]=steps.value
    if(!first)return errors(name+'.script: expected at least one step')
    return value({description:fragment.description,requiresInit:fragment.requiresInit??false,steps:[first,...rest]})
}
export function resolveScripts(syntax:ExecutorSyntax,fragments:ScriptFragments):ErrorsOr<Scripts>{
    return mapErrorsOr(flattenArrayOfErrorsOr(Object.entries(fragments).map(([name,fragment])=>mapErrorsOr(resolveScript(syntax,name,fragment),script=>[name,script] as const))),Object.fromEntries)
}
