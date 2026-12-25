import {defaultFunctions} from '@laoban/template'
import type {TemplateFunction} from '@laoban/template'
import {dirname,extname,resolve} from 'node:path'
import {errors,value,isErrors,makeErrorFromException,flatMapErrorsOr,flatMapErrorsOrK,mapErrorsOr,flattenArrayOfErrorsOr} from '@laoban/errors'
import type {ErrorsOr} from '@laoban/errors'
import {discoverAll,dependencyOrder,traverseFragments,buildGraphWith} from '@laoban/graph'
import type {DiscoveredGraph,FragmentSource} from '@laoban/graph'
import {reduceAcyclicGraph} from '@laoban/topological-sort'
import {parseGuard,compileGuard,parseScriptFragments,validateScriptFragments,mergeScriptFragments,resolveScripts,standardExecutorSyntax} from '@laoban/script-config'
import type {Guard,CompiledGuard,ScriptFragments,ExecutorSyntax,Scripts} from '@laoban/script-config'
import {isDocumentObject,readLocalDocument} from './documents'
import type {DocumentValue,DocumentObject} from './documents'
import type {LocalFileAccess} from './workspace'
import type {StructuredFileFormats} from './structured-formats'

export function configurationReferences(v:DocumentValue):ErrorsOr<readonly string[]>{
    if(!isDocumentObject(v))return errors('expected configuration object')
    if(!Object.hasOwn(v,'parents'))return value([])
    const parents=v.parents
    return Array.isArray(parents)&&parents.every(p=>typeof p==='string'&&p.trim())?value(parents as string[]):errors('parents: expected list of non-empty reference strings')
}
/** Canonical absolute path identity, with extension inference only for parent references. */
export async function identifyLocalName(files:LocalFileAccess,path:string):Promise<ErrorsOr<string>>{
    if(path.includes('://'))return errors('URL acquisition is unsupported: '+path)
    try{
        if(await files.inspect(path)!=='file')return errors('Missing configuration file: '+path)
        const canonical=await files.canonicalPath(path)
        return value(process.platform==='win32'?canonical.toLowerCase():canonical)
    }catch(e){return makeErrorFromException('Identify configuration '+path,e)}
}
export function configurationFileSource(files:LocalFileAccess,formats:StructuredFileFormats):FragmentSource<DocumentValue>{
    return {
        references:configurationReferences,fetch:name=>readLocalDocument(files.readBytes,name,formats),
        resolve:(declaring,reference)=>{
            if(/^[a-z][a-z0-9+.-]*:\/\//i.test(reference))return Promise.resolve(errors('URL acquisition is unsupported: '+reference))
            const path=resolve(dirname(declaring),reference)
            return identifyLocalName(files,extname(path)?path:path+'.yaml')
        }
    }
}
export async function discoverConfiguration(files:LocalFileAccess,root:string,formats:StructuredFileFormats):Promise<ErrorsOr<DiscoveredGraph<DocumentValue>>>{
    return flatMapErrorsOrK(await identifyLocalName(files,root),canonical=>discoverAll(configurationFileSource(files,formats),canonical))
}

export interface CanonicalContribution {
    readonly inheritedBy?:Guard
    readonly evaluateInheritance:CompiledGuard
    readonly scripts:ScriptFragments
    readonly properties:DocumentObject
    readonly otherFields:DocumentObject
}
const contextual=<T>(prefix:string,result:ErrorsOr<T>):ErrorsOr<T>=>isErrors(result)?{...result,errors:result.errors.map(e=>prefix+': '+e)}:result
export function canonicaliseContribution(source:string,v:DocumentValue,syntax:ExecutorSyntax=standardExecutorSyntax,functions:ReadonlyMap<string,TemplateFunction>=defaultFunctions):ErrorsOr<CanonicalContribution>{
    if(!isDocumentObject(v))return errors(source+': expected configuration object')
    const refs=contextual(source,configurationReferences(v));if(isErrors(refs))return refs
    const props=Object.hasOwn(v,'properties')?v.properties:{}
    if(!isDocumentObject(props))return errors(source+': properties: expected object')
    if(Object.hasOwn(v,'variables')&&!isDocumentObject(v.variables))return errors(source+': variables: expected object')
    const scripts=parseScriptFragments(source,Object.hasOwn(v,'scripts')?v.scripts!:{})
    const guard:ErrorsOr<Guard|undefined>=Object.hasOwn(v,'inheritedBy')?parseGuard(v.inheritedBy!,'inheritedBy'):value(undefined)
    const scriptCheck=flatMapErrorsOr(scripts,s=>contextual(source,validateScriptFragments(syntax,s,functions)))
    const compiled=flatMapErrorsOr(guard,g=>g?contextual('inheritedBy',compileGuard(g,functions)):value(()=>value(true)))
    const checked=flattenArrayOfErrorsOr<unknown>([scriptCheck,contextual(source,compiled)])
    if(isErrors(checked))return checked
    if(isErrors(scripts)||isErrors(guard)||isErrors(compiled))return errors(source+': invalid contribution')
    const otherFields=Object.fromEntries(Object.entries(v).filter(([key])=>!['parents','scripts','inheritedBy'].includes(key)))
    return {...checked,value:{scripts:scripts.value,properties:props,otherFields,evaluateInheritance:compiled.value,...(guard.value===undefined?{}:{inheritedBy:guard.value})}}
}
const validated=Symbol('canonical configuration')
export interface CanonicalConfiguration {readonly [validated]:true;readonly graph:DiscoveredGraph<CanonicalContribution>;readonly order:readonly string[]}
export function canonicaliseConfiguration(graph:DiscoveredGraph<DocumentValue>,syntax:ExecutorSyntax=standardExecutorSyntax,functions:ReadonlyMap<string,TemplateFunction>=defaultFunctions):ErrorsOr<CanonicalConfiguration>{
    const canonical=traverseFragments(graph,(n,v)=>canonicaliseContribution(n,v,syntax,functions)),order=dependencyOrder(graph)
    const both=flattenArrayOfErrorsOr<unknown>([order,canonical])
    if(isErrors(both))return both
    if(isErrors(canonical)||isErrors(order))return errors('Invalid canonical configuration')
    return {...both,value:{[validated]:true,graph:canonical.value,order:order.value}}
}
export type OrderedContribution=readonly [name:string,contribution:CanonicalContribution]
export interface Decision {readonly name:string;readonly contribution:CanonicalContribution;readonly included:boolean}
export type ContributionSelection=readonly Decision[]
export const orderedContributions=(canonical:CanonicalConfiguration):OrderedContribution[]=>
    canonical.order.map(name=>[name,canonical.graph.fragments.get(name)!.value])
export function selectOrderedContributions(dictionary:DocumentObject,ordered:readonly OrderedContribution[]):ErrorsOr<ContributionSelection>{
    return flattenArrayOfErrorsOr(ordered.map(([name,contribution])=>mapErrorsOr(
        contextual(name+': inheritedBy',contribution.evaluateInheritance(dictionary)),included=>({name,contribution,included}))))
}
export const selectContributions=(dictionary:DocumentObject,canonical:CanonicalConfiguration)=>selectOrderedContributions(dictionary,orderedContributions(canonical))
export const includedContributions=(selection:ContributionSelection)=>selection.filter(s=>s.included).map(s=>[s.name,s.contribution] as const)
export const mergeContributions=(selection:ContributionSelection):ScriptFragments=>
    includedContributions(selection).reduce((a,[,c])=>mergeScriptFragments(a,c.scripts),{} as ScriptFragments)
export const resolveSelectedScripts=(syntax:ExecutorSyntax,selection:ContributionSelection):ErrorsOr<Scripts>=>resolveScripts(syntax,mergeContributions(selection))
export function reducedEdges<T>(graph:DiscoveredGraph<T>):ErrorsOr<(source:string,target:string)=>boolean>{
    return flatMapErrorsOr(buildGraphWith<string,T,boolean>((a)=>a,[...graph.fragments].map(([n,f])=>[n,f.value]),[...graph.fragments].flatMap(([n,f])=>f.references.map(r=>[n,r.resolved,true]))),
        topology=>mapErrorsOr(reduceAcyclicGraph(topology),reduced=>(source,target)=>!!reduced.outgoing.get(source)?.has(target)))
}
