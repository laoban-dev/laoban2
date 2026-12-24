import {errors,value,flatMapErrorsOr,mapErrorsOr,flattenArrayOfErrorsOr} from '@laoban/errors';
import type {ErrorsOr} from '@laoban/errors';
import {isJsonObject,ownJsonProperty} from '@laoban/records';
import type {JsonValue,JsonObject} from '@laoban/records';
import type {BinaryOperator,Expression} from './ast';

/** jq filters produce ordered streams: zero, one, or many JSON values. */
export type StreamQuery=(input:JsonValue)=>ErrorsOr<JsonValue[]>;
/** Ordinary consumers require exactly one explicitly constructed JSON result. */
export type JsonQuery=(input:JsonValue)=>ErrorsOr<JsonValue>;
export type ObjectQuery=(input:JsonValue)=>ErrorsOr<JsonObject>;

export const identityQuery:StreamQuery=input=>value([input]);
function traverse<T,U>(items:readonly T[],fn:(item:T)=>ErrorsOr<U>):ErrorsOr<U[]>{
    return flattenArrayOfErrorsOr(items.map(fn));
}
function concatMap<T,U>(items:readonly T[],fn:(item:T)=>ErrorsOr<U[]>):ErrorsOr<U[]>{
    return mapErrorsOr(traverse(items,fn),streams=>streams.flat());
}
export const composeQueries=(first:StreamQuery,second:StreamQuery):StreamQuery=>input=>
    flatMapErrorsOr(first(input),items=>concatMap(items,second));
export const collectQuery=(query:StreamQuery):StreamQuery=>input=>mapErrorsOr(query(input),items=>[items]);
export const singleResult=(query:StreamQuery):JsonQuery=>input=>flatMapErrorsOr(query(input),items=>
    items.length===1?value(items[0]!):errors('Expected exactly one JSON result; got '+items.length+' (use an explicit array or object construction)'));
export const objectResult=(query:JsonQuery):ObjectQuery=>input=>flatMapErrorsOr(query(input),item=>
    isJsonObject(item)?value(item):errors('Expected a JSON object result'));

const truthy=(v:JsonValue)=>v!==null&&v!==false;
const typeOf=(v:JsonValue)=>v===null?'null':Array.isArray(v)?'array':typeof v;
const mismatch=(op:string,left:JsonValue,right?:JsonValue)=>errors(op+': unsupported '+typeOf(left)+(right===undefined?'':' and '+typeOf(right)));
const finite=(n:number,op:string):ErrorsOr<JsonValue>=>Number.isFinite(n)?value(n):errors(op+': non-finite numeric result');
const stringCompare=(a:string,b:string):number=>{
    // jq sorts Unicode code points, not UTF-16 code units.
    const as=[...a],bs=[...b];
    for(let i=0;i<Math.min(as.length,bs.length);i++){
        const difference=as[i]!.codePointAt(0)!-bs[i]!.codePointAt(0)!;
        if(difference)return difference;
    }
    return as.length-bs.length;
};
const ranks=(v:JsonValue)=>v===null?0:v===false?1:v===true?2:typeof v==='number'?3:typeof v==='string'?4:Array.isArray(v)?5:6;
function compareArrays(a:readonly JsonValue[],b:readonly JsonValue[]):number{
    for(let i=0;i<Math.min(a.length,b.length);i++){const c=compareJson(a[i]!,b[i]!);if(c)return c;}
    return a.length-b.length;
}
/** Structural JSON comparison, with jq's total type ordering. Object key
 * order does not affect equality. */
export function compareJson(a:JsonValue,b:JsonValue):number{
    const rank=ranks(a)-ranks(b);
    if(rank)return rank;
    if(a===b)return 0;
    if(typeof a==='number'&&typeof b==='number')return a<b?-1:a>b?1:0;
    if(typeof a==='string'&&typeof b==='string')return stringCompare(a,b);
    if(Array.isArray(a)&&Array.isArray(b))return compareArrays(a,b);
    if(isJsonObject(a)&&isJsonObject(b)){
        const ak=Object.keys(a).sort(stringCompare),bk=Object.keys(b).sort(stringCompare);
        return compareArrays(ak,bk)||compareArrays(ak.map(k=>a[k]!),bk.map(k=>b[k]!));
    }
    return 0;
}
function index(target:JsonValue,key:JsonValue):ErrorsOr<JsonValue>{
    if(typeof key==='string'){
        if(target===null)return value(null);
        if(isJsonObject(target))return value(ownJsonProperty(target,key)??null);
    }
    if(typeof key==='number'&&Number.isFinite(key)){
        if(target===null)return value(null);
        if(Array.isArray(target)){
            const n=Math.trunc(key),position=n<0?target.length+n:n;
            return value(target[position]??null);
        }
    }
    return mismatch('Cannot index',target,key);
}
function iterate(target:JsonValue):ErrorsOr<JsonValue[]>{
    return Array.isArray(target)?value([...target]):isJsonObject(target)?value(Object.values(target)):mismatch('Cannot iterate',target);
}
function add(left:JsonValue,right:JsonValue):ErrorsOr<JsonValue>{
    if(left===null)return value(right);if(right===null)return value(left);
    if(typeof left==='number'&&typeof right==='number')return finite(left+right,'+');
    if(typeof left==='string'&&typeof right==='string')return value(left+right);
    if(Array.isArray(left)&&Array.isArray(right))return value(left.concat(right));
    // jq + is a shallow right-biased merge, NOT Laoban's configuration deep
    // merge. Object spread defines own data keys (including "__proto__").
    if(isJsonObject(left)&&isJsonObject(right))return value({...left,...right});
    return mismatch('+',left,right);
}
/** jq object multiplication recursively merges object/object collisions;
 * every other collision takes the right value (including null and arrays).
 * Unlike configuration inheritance, prototype-looking keys remain data. */
function mergeObjects(left:JsonObject,right:JsonObject):JsonObject{
    return Object.fromEntries([
        ...Object.entries(left),
        ...Object.entries(right).map(([key,item])=>{
            const prior=ownJsonProperty(left,key);
            return [key,isJsonObject(prior)&&isJsonObject(item)?mergeObjects(prior,item):item] as const;
        })
    ]);
}
function calculate(op:BinaryOperator,a:JsonValue,b:JsonValue):ErrorsOr<JsonValue>{
    switch(op){
        case '==':return value(compareJson(a,b)===0);
        case '!=':return value(compareJson(a,b)!==0);
        case '<':return value(compareJson(a,b)<0);
        case '<=':return value(compareJson(a,b)<=0);
        case '>':return value(compareJson(a,b)>0);
        case '>=':return value(compareJson(a,b)>=0);
        case '+':return add(a,b);
        case '-':
            if(Array.isArray(a)&&Array.isArray(b))return value(a.filter(x=>!b.some(y=>compareJson(x,y)===0)));
            if(typeof a==='number'&&typeof b==='number')return finite(a-b,op);
            break;
        case '*':
            if(typeof a==='number'&&typeof b==='number')return finite(a*b,op);
            if(isJsonObject(a)&&isJsonObject(b))return value(mergeObjects(a,b));
            break;
        case '/':
            if(typeof a==='number'&&typeof b==='number')return b===0?errors('Division by zero'):finite(a/b,op);
            if(typeof a==='string'&&typeof b==='string')return value(a===''?[]:b===''?[...a]:a.split(b));
            break;
        case '%':if(typeof a==='number'&&typeof b==='number'){
            const divisor=Math.trunc(b);return divisor===0?errors('Modulo by zero'):finite(Math.trunc(a)%divisor,op);
        }break;
    }
    return mismatch(op,a,b);
}
function aggregate(input:JsonValue,kind:'add'|'min'|'max'):ErrorsOr<JsonValue>{
    const items=Array.isArray(input)?input:kind==='add'&&isJsonObject(input)?Object.values(input):undefined;
    if(items===undefined)return mismatch(kind,input);
    if(items.length===0)return value(null);
    let result:ErrorsOr<JsonValue>=value(items[0] as JsonValue);
    for(const item of items.slice(1)){
        result=flatMapErrorsOr(result,current=>kind==='add'?add(current,item):
            value((kind==='min'?compareJson(item,current)<0:compareJson(item,current)>0)?item:current));
        if('errors' in result)return result;
    }
    return result;
}
function fromEntries(input:JsonValue):ErrorsOr<JsonValue>{
    return flatMapErrorsOr(iterate(input),items=>mapErrorsOr(traverse(items,item=>{
        if(!isJsonObject(item))return mismatch('from_entries expects entry objects',item);
        const key=['key','Key','name','Name'].map(k=>ownJsonProperty(item,k)).find(k=>k!==undefined&&truthy(k));
        if(typeof key!=='string')return errors('from_entries requires a string entry key');
        const field=Object.hasOwn(item,'value')?'value':'Value';
        return value([key,ownJsonProperty(item,field)??null] as const);
    }),entries=>Object.fromEntries(entries)));
}
function call(name:string,args:readonly Expression[],input:JsonValue):ErrorsOr<JsonValue[]>{
    const one=(r:ErrorsOr<JsonValue>)=>mapErrorsOr(r,v=>[v]);
    const arg=args[0];
    switch(name){
        case 'empty':return value([]);
        case 'values':return value(input===null?[]:[input]);
        case 'not':return value([!truthy(input)]);
        case 'type':return value([typeOf(input)]);
        case 'length':
            if(input===null)return value([0]);
            if(typeof input==='number')return one(finite(Math.abs(input),'length'));
            if(typeof input==='string')return value([[...input].length]);
            if(Array.isArray(input))return value([input.length]);
            if(isJsonObject(input))return value([Object.keys(input).length]);
            return mismatch('length',input);
        case 'keys':case 'keys_unsorted':
            if(Array.isArray(input))return value([input.map((_,i)=>i)]);
            if(isJsonObject(input))return value([name==='keys'?Object.keys(input).sort(stringCompare):Object.keys(input)]);
            return mismatch(name,input);
        case 'has':return flatMapErrorsOr(evaluate(arg!,input),keys=>traverse(keys,key=>{
            if(input===null&&(typeof key==='string'||typeof key==='number'))return value(false);
            if(isJsonObject(input)&&typeof key==='string')return value(Object.hasOwn(input,key));
            if(Array.isArray(input)&&typeof key==='number'&&Number.isFinite(key))return value(Math.trunc(key)>=0&&Math.trunc(key)<input.length);
            return mismatch('has',input,key);
        }));
        case 'to_entries':
            if(Array.isArray(input))return value([input.map((v,i)=>({key:i,value:v}))]);
            if(isJsonObject(input))return value([Object.entries(input).map(([key,v])=>({key,value:v}))]);
            return mismatch(name,input);
        case 'from_entries':return one(fromEntries(input));
        case 'with_entries':return flatMapErrorsOr(call('to_entries',[],input),entries=>
            flatMapErrorsOr(concatMap(entries,items=>call('map',args,items)),mapped=>concatMap(mapped,items=>call('from_entries',[],items))));
        case 'add':case 'min':case 'max':return one(aggregate(input,name));
        case 'map':return flatMapErrorsOr(iterate(input),items=>mapErrorsOr(concatMap(items,item=>evaluate(arg!,item)),mapped=>[mapped]));
        case 'map_values':
            if(Array.isArray(input))return mapErrorsOr(traverse(input,item=>evaluate(arg!,item)),items=>[items.flatMap(v=>v.slice(0,1))]);
            if(isJsonObject(input))return mapErrorsOr(traverse(Object.entries(input),([key,item])=>
                mapErrorsOr(evaluate(arg!,item),v=>({key,values:v}))),items=>[Object.fromEntries(items.filter(e=>e.values.length).map(e=>[e.key,e.values[0]!]))]);
            return mismatch(name,input);
        case 'select':return mapErrorsOr(evaluate(arg!,input),items=>items.filter(truthy).map(()=>input));
        default:return errors('Unsupported query function '+name);
    }
}
function binary(op:BinaryOperator,left:Expression,right:Expression,input:JsonValue):ErrorsOr<JsonValue[]>{
    switch(op){
        case '|':return flatMapErrorsOr(evaluate(left,input),items=>concatMap(items,v=>evaluate(right,v)));
        case ',':return flatMapErrorsOr(evaluate(left,input),l=>mapErrorsOr(evaluate(right,input),r=>l.concat(r)));
        case '//':return flatMapErrorsOr(evaluate(left,input),items=>{
            const selected=items.filter(truthy);return selected.length?value(selected):evaluate(right,input);
        });
        case 'and':case 'or':return flatMapErrorsOr(evaluate(left,input),items=>concatMap(items,item=>{
            const yes=truthy(item);
            if(op==='and'&&!yes||op==='or'&&yes)return value([yes]);
            return mapErrorsOr(evaluate(right,input),r=>r.map(truthy));
        }));
        default:
            // jq's ordinary binary operators evaluate both operands against
            // the original input and emit right-major Cartesian products.
            return flatMapErrorsOr(evaluate(right,input),rs=>rs.length?flatMapErrorsOr(evaluate(left,input),ls=>
                concatMap(rs,r=>traverse(ls,l=>calculate(op,l,r)))):value([]));
    }
}
export function evaluate(ast:Expression,input:JsonValue):ErrorsOr<JsonValue[]>{
    switch(ast.kind){
        case 'identity':return identityQuery(input);
        case 'literal':return value([ast.value]);
        case 'index':return flatMapErrorsOr(evaluate(ast.key,input),keys=>keys.length?flatMapErrorsOr(evaluate(ast.target,input),targets=>
            concatMap(keys,key=>traverse(targets,target=>index(target,key)))):value([]));
        case 'iterate':return flatMapErrorsOr(evaluate(ast.target,input),items=>concatMap(items,iterate));
        case 'array':return ast.body===null?value([[]]):mapErrorsOr(evaluate(ast.body,input),items=>[items]);
        case 'negate':return flatMapErrorsOr(evaluate(ast.operand,input),items=>traverse(items,item=>
            typeof item==='number'?finite(-item,'unary -'):mismatch('unary -',item)));
        case 'call':return call(ast.name,ast.args,input);
        case 'binary':return binary(ast.op,ast.left,ast.right,input);
        case 'object':{
            let partial:ErrorsOr<JsonObject[]>=value([{}]);
            for(const field of ast.fields){
                partial=flatMapErrorsOr(partial,objects=>{
                    if(!objects.length)return value([]);
                    return flatMapErrorsOr(evaluate(field.key,input),keys=>{
                        if(keys.some(key=>typeof key!=='string'))return errors('Object keys must be strings');
                        if(!keys.length)return value([]);
                        return mapErrorsOr(evaluate(field.value,input),values=>
                            objects.flatMap(object=>keys.flatMap(key=>values.map(v=>({...object,[key as string]:v})))));
                    });
                });
                if('errors' in partial)return partial;
            }
            return partial;
        }
    }
}
