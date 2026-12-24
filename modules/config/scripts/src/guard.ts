import {compileValueTemplate,truthy,defaultFunctions} from '@laoban/template'
import type {JsonValue,ValueEvaluator,TemplateFunction} from '@laoban/template'
import {mapErrorsOr,value,flatMapErrorsOr} from '@laoban/errors'
import type {ErrorsOr} from '@laoban/errors'
import type {Guard} from './fragment'

export type CompiledGuard=(dictionary:JsonValue)=>ErrorsOr<boolean>
export type GuardDecision='passed'|'rejected'|'missing'|'default-rejected'|'equality-rejected'|'default-equality-rejected'
function equal(a:JsonValue,b:JsonValue):boolean {
    if(a===b)return true
    if(Array.isArray(a))return Array.isArray(b)&&a.length===b.length&&a.every((v,i)=>equal(v,b[i]!))
    if(a===null||b===null||typeof a!=='object'||typeof b!=='object'||Array.isArray(b))return false
    const keys=Object.keys(a)
    return keys.length===Object.keys(b).length&&keys.every(k=>Object.hasOwn(b,k)&&equal(a[k]!,b[k]!))
}
export function compileGuardDecision(guard:Guard,functions:ReadonlyMap<string,TemplateFunction>=defaultFunctions):ErrorsOr<(dictionary:JsonValue)=>ErrorsOr<GuardDecision>>{
    const resolved:ErrorsOr<ValueEvaluator>=typeof guard.value==='string'?compileValueTemplate(guard.value,functions):value(()=>value(guard.value))
    return mapErrorsOr(resolved,evaluate=>dictionary=>mapErrorsOr(evaluate(dictionary),actual=>{
        const fallback=actual===undefined,v=fallback?guard.default:actual
        if(v===undefined)return 'missing'
        if(guard.equals!==undefined)return equal(v,guard.equals)?'passed':fallback?'default-equality-rejected':'equality-rejected'
        return truthy(v)?'passed':fallback?'default-rejected':'rejected'
    }))
}
export const compileGuard=(guard:Guard,functions=defaultFunctions):ErrorsOr<CompiledGuard>=>
    mapErrorsOr(compileGuardDecision(guard,functions),evaluate=>dictionary=>mapErrorsOr(evaluate(dictionary),decision=>decision==='passed'))
export const evaluateGuard=(dictionary:JsonValue,guard:Guard):ErrorsOr<boolean>=>flatMapErrorsOr(compileGuard(guard),compiled=>compiled(dictionary))
export const evaluateGuardDecision=(dictionary:JsonValue,guard:Guard):ErrorsOr<GuardDecision>=>flatMapErrorsOr(compileGuardDecision(guard),compiled=>compiled(dictionary))
