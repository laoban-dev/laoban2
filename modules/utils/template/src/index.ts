import {errors,value,flatMapErrorsOr,flattenArrayOfErrorsOr,mapErrorsOr} from '@laoban/errors'
import type {ErrorsOr} from '@laoban/errors'

export type JsonValue = null | boolean | number | string | JsonValue[] | {readonly [key:string]:JsonValue}
export type ValueEvaluator = (dictionary:JsonValue)=>ErrorsOr<JsonValue|undefined>
export type BoundFunction = (dictionary:JsonValue,input:JsonValue|undefined)=>ErrorsOr<JsonValue|undefined>
export type TemplateFunction = (args:readonly JsonValue[])=>ErrorsOr<BoundFunction>
export const truthy = (v:JsonValue|undefined):boolean => v!==undefined && v!==null && v!==false && v!==0 && v!==''
export const valueText = (v:JsonValue):string => typeof v==='string'?v:JSON.stringify(v)

function lookup(dictionary:JsonValue,keys:readonly string[]):JsonValue|undefined {
    let result:JsonValue|undefined=dictionary
    for(const key of keys){
        if(Array.isArray(result)) {
            if(!/^[0-9]+$/.test(key))return undefined
            result=result[Number(key)]
        } else if(result!==null && typeof result==='object' && Object.hasOwn(result,key))result=result[key]
        else return undefined
    }
    return result
}
// Parse only at compile time. Evaluation never reparses expressions.
class SyntaxError extends Error {}
const invalid=(message:string):never=>{throw new SyntaxError(message)}
function quoted(text:string):string|undefined {
    if(!/^['"]/.test(text))return undefined
    const q=text[0];let out=''
    for(let i=1;i<text.length;i++){
        const c=text[i]!
        if(c===q){if(i!==text.length-1)return invalid('Unexpected text after quoted literal'); return out}
        if(c!=='\\'){out+=c;continue}
        const next=text[++i]!
        const escapes:Record<string,string>={'\\':'\\',"'":"'",'"':'"',n:'\n',r:'\r',t:'\t',b:'\b',f:'\f'}
        if(!Object.hasOwn(escapes,next))return invalid('Invalid quoted escape')
        out+=escapes[next]
    }
    return invalid('Unclosed quote')
}
function split(text:string,delimiter:string):string[] {
    let start=0,depth=0,quote='',result:string[]=[]
    for(let i=0;i<text.length;i++){
        const c=text[i]!
        if(quote){if(c==='\\')i++;else if(c===quote)quote='';continue}
        if(c==="'"||c==='"'){quote=c;continue}
        if(c==='(')depth++
        else if(c===')'){if(--depth<0)invalid('Unbalanced parentheses')}
        else if(c===delimiter&&depth===0){result.push(text.slice(start,i).trim());start=i+1}
    }
    if(quote||depth)invalid('Unbalanced expression')
    result.push(text.slice(start).trim());return result
}
function path(text:string):string[] {
    return split(text,'.').map(key=>{
        if(!key) return invalid('Empty path segment')
        const literal=quoted(key)
        if(literal!==undefined)return literal
        if(/[\s.|'"(),{}?:]/u.test(key))return invalid('Invalid variable path: '+text)
        return key
    })
}
function primitive(s:string):JsonValue|undefined {
    const q=quoted(s);if(q!==undefined)return q
    if(/^(true|false|null|-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?)$/.test(s)){
        const v=JSON.parse(s);if(typeof v==='number'&&!Number.isFinite(v))return invalid('Non-finite number');return v
    }
    return undefined
}
const lift=(transform:(s:string)=>string):TemplateFunction=>args=>args.length?errors('Expected no arguments'):value((_d,v)=>value(v==null?v:transform(valueText(v))))
export const defaultFunctions:ReadonlyMap<string,TemplateFunction>=new Map<string,TemplateFunction>([
    ['default',args=>args.length===1?value((_d,v)=>value(v??args[0])):errors('default expects one argument')],
    ['defaultFrom',args=>{
        if(args.length!==1||typeof args[0]!=='string')return errors('defaultFrom expects one variable path')
        const keys=path(args[0]);return value((d,v)=>value(v??lookup(d,keys)))
    }],
    ['toUpperCase',lift(s=>s.toUpperCase())],['toLowerCase',lift(s=>s.toLowerCase())],
    ['lastSegment',lift(s=>s.replace(/\/+$/,'').split('/').at(-1)!)],
    ['forwardSlashToDot',lift(s=>s.replaceAll('/','.'))],['toPackage',lift(s=>s.replaceAll('.','/'))]
])
function expression(source:string,functions:ReadonlyMap<string,TemplateFunction>,warnings:string[]):ValueEvaluator {
    if(!source.trim())return invalid('Empty expression')
    // Locate the first top-level ternary, then its matching colon, allowing nested branches.
    let depth=0,quote='',question=-1,nested=0
    for(let i=0;i<source.length;i++){
        const c=source[i]!
        if(quote){if(c==='\\')i++;else if(c===quote)quote='';continue}
        if(c==="'"||c==='"'){quote=c;continue}
        if(c==='(')depth++;else if(c===')')depth--
        if(depth!==0)continue
        if(c==='?'){if(question<0)question=i;else nested++}
        if(c===':'&&question>=0){if(nested){nested--;continue}
            const condition=expression(source.slice(0,question),functions,warnings),yes=expression(source.slice(question+1,i),functions,warnings),no=expression(source.slice(i+1),functions,warnings)
            return d=>flatMapErrorsOr(condition(d),v=>(truthy(v)?yes:no)(d))
        }
    }
    if(question>=0)return invalid('Missing ternary colon')
    const [initial,...pipes]=split(source,'|');if(!initial)return invalid('Missing initial expression')
    let evaluate:ValueEvaluator
    if(initial.startsWith('(')&&initial.endsWith(')'))evaluate=expression(initial.slice(1,-1),functions,warnings)
    else {
        // A quoted segment followed by a dot is a path, not a literal.
        const literal=split(initial,'.').length===1 || !/^['"]/.test(initial)?primitive(initial):undefined
        if(literal!==undefined)evaluate=()=>value(literal)
        else {const keys=path(initial);evaluate=d=>value(lookup(d,keys))}
    }
    const bound=pipes.map(pipe=>{
        const match=/^([A-Za-z_][\w-]*)(?:\(([\s\S]*)\))?$/.exec(pipe)
        if(!match)return invalid('Invalid function: '+pipe)
        const fn=functions.get(match[1]!);if(!fn)return invalid('Unknown function: '+match[1])
        const args=match[2]===undefined||!match[2].trim()?[]:split(match[2],',').map(arg=>arg?primitive(arg)??(arg==='null'?null:arg):invalid('Empty argument'))
        const result=fn(args);warnings.push(...result.warnings??[]);if('errors' in result)return invalid(result.errors.join('; '));return result.value
    })
    return d=>{
        let result=evaluate(d)
        for(const fn of bound){result=flatMapErrorsOr(result,v=>fn(d,v))}
        return result
    }
}
function compileTemplate(source:string,functions:ReadonlyMap<string,TemplateFunction>,strictText:boolean):ErrorsOr<ValueEvaluator> {
    const warnings:string[]=[],issues:string[]=[]
    const notices=()=>warnings.length?{warnings}:{}
    try{
        const chunks:(string|ValueEvaluator)[]=[];let start=0
        for(let i=0;i<source.length-1;i++){
            if(source[i]!=='$'||source[i+1]!=='{')continue
            let quote='',end=i+2
            for(;end<source.length;end++){
                const c=source[end]!
                if(quote){if(c==='\\')end++;else if(c===quote)quote='';continue}
                if(c==="'"||c==='"')quote=c
                else if(c==='}')break
            }
            if(end>=source.length)break // historical unclosed markers remain literal
            if(end===i+2)continue // empty markers are literal
            if(i>start)chunks.push(source.slice(start,i))
            try{chunks.push(expression(source.slice(i+2,end),functions,warnings))}
            catch(e){if(e instanceof SyntaxError)issues.push(source.slice(i,end+1)+': '+e.message);else throw e}
            start=end+1;i=end
        }
        if(start<source.length)chunks.push(source.slice(start))
        if(issues.length)return {errors:issues,...notices()}
        if(!strictText&&chunks.length===1&&typeof chunks[0]==='function')return {...value(chunks[0]),...notices()}
        const evaluator:ValueEvaluator=d=>{
            const results=chunks.map(chunk=>typeof chunk==='string'?value(chunk):strictText?flatMapErrorsOr(chunk(d),v=>v==null?errors('Missing or null template value in '+source):value(v)):chunk(d))
            return mapErrorsOr(flattenArrayOfErrorsOr(results),vals=>vals.some(v=>v===undefined)?undefined:vals.map(v=>valueText(v!)).join(''))
        }
        return {...value(evaluator),...notices()}
    }catch(e){if(e instanceof SyntaxError)return {errors:[e.message],...notices()};throw e}
}

export const compileValueTemplate=(source:string,functions=defaultFunctions):ErrorsOr<ValueEvaluator> =>
    compileTemplate(source,functions,false)
export type TextEvaluator=(dictionary:JsonValue)=>ErrorsOr<string>
/** Strict command/directory rendering: every placeholder must be present and
 * non-null. Native false, zero and empty strings are valid interpolations. */
export const compileTextTemplate=(source:string,functions=defaultFunctions):ErrorsOr<TextEvaluator> =>
    mapErrorsOr(compileTemplate(source,functions,true),evaluate=>dictionary=>
        flatMapErrorsOr(evaluate(dictionary),v=>typeof v==='string'?value(v):errors('Expected rendered text')))
