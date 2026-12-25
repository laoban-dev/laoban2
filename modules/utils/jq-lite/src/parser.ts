import {errors,value} from '@laoban/errors';
import type {ErrorsOr} from '@laoban/errors';
import {identity,literal} from './ast';
import type {BinaryOperator,Expression,Field} from './ast';

type Token={readonly kind:'symbol'|'identifier'|'number'|'string'|'end';readonly text:string;readonly offset:number};
const querySyntaxError=Symbol('QuerySyntaxError');
const isQuerySyntaxError=(error:unknown):error is Error=>error instanceof Error&&Object.hasOwn(error,querySyntaxError);
const invalid=(message:string,offset:number):never=>{
    throw Object.defineProperty(new Error(message+' at column '+(offset+1)),querySyntaxError,{value:true});
};
function tokens(source:string):Token[]{
    const result:Token[]=[];
    let offset=0;
    while(offset<source.length){
        const tail=source.slice(offset),ch=tail[0]!;
        if(/^\s/.test(ch)){offset++;continue;}
        if(ch==='#'){const end=source.indexOf('\n',offset);offset=end<0?source.length:end+1;continue;}
        let text:string|undefined,kind:Token['kind']='symbol';
        if(ch==='"'){
            let i=offset+1;
            for(;i<source.length&&source[i]!=='"';i++)if(source[i]==='\\')i++;
            if(i>=source.length)invalid('Unclosed string',offset);
            text=source.slice(offset,i+1);kind='string';
            try{JSON.parse(text);}catch{invalid('Invalid JSON string (interpolation is not supported)',offset);}
        }else if((text=/^(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?/.exec(tail)?.[0])!==undefined)kind='number';
        else if((text=/^[A-Za-z_][A-Za-z0-9_]*/.exec(tail)?.[0])!==undefined)kind='identifier';
        else text=/^(?:\/\/|==|!=|<=|>=|[.()[\]{},:|+\-*/%<>])/.exec(tail)?.[0];
        if(text===undefined)invalid('Unsupported token '+JSON.stringify(ch),offset);
        result.push({kind,text:text!,offset});offset+=text!.length;
    }
    result.push({kind:'end',text:'',offset});
    return result;
}
const precedence:Readonly<Partial<Record<BinaryOperator,number>>>={'|':1,',':2,'//':3,or:4,and:5,'==':6,'!=':6,'<':6,'<=':6,'>':6,'>=':6,'+':7,'-':7,'*':8,'/':8,'%':8};
const arities:Readonly<Record<string,number>>=Object.freeze({
    map:1,map_values:1,with_entries:1,select:1,has:1,
    length:0,keys:0,keys_unsorted:0,add:0,min:0,max:0,type:0,not:0,empty:0,values:0,
    to_entries:0,from_entries:0
});
/** A cursor belongs only to this invocation; the grammar is unchanged. */
function parseTokens(input:readonly Token[]):Expression{
    let cursor=0;
    function peek():Token{return input[cursor]!;}
    function take():Token{return input[cursor++]!;}
    function accept(text:string):boolean{
        if(peek().text!==text||peek().kind==='end')return false;
        take();return true;
    }
    function expect(text:string):void{if(!accept(text))invalid('Expected '+text,peek().offset);}
    function expression(min=1):Expression{
        let left=prefix();
        while(true){
            const next=peek(),op=next.text as BinaryOperator;
            const rank=(next.kind==='symbol'||next.kind==='identifier')&&Object.hasOwn(precedence,op)?precedence[op]:undefined;
            if(rank===undefined||rank<min)break;
            take();
            const right=expression(rank+(op==='|'||op==='//'?0:1));
            left={kind:'binary',op,left,right};
        }
        return left;
    }
    function prefix():Expression{
        if(accept('-'))return {kind:'negate',operand:prefix()};
        let result=primary();
        while(true){
            if(accept('[')){
                if(accept(']'))result={kind:'iterate',target:result};
                else {const key=expression();expect(']');result={kind:'index',target:result,key};}
            }else if(accept('.')){
                result=property(result);
            }else return result;
        }
    }
    function property(target:Expression):Expression{
        const key=take();
        if(key.kind!=='identifier'&&key.kind!=='string')return invalid('Expected property name',key.offset);
        return {kind:'index',target,key:literal(key.kind==='string'?JSON.parse(key.text):key.text)};
    }
    function primary():Expression{
        const token=take();
        if(token.kind==='number'){
            const n=Number(token.text);
            return Number.isFinite(n)?literal(n):invalid('Non-finite number',token.offset);
        }
        if(token.kind==='string')return literal(JSON.parse(token.text));
        if(token.kind==='identifier'){
            if(token.text==='true'||token.text==='false'||token.text==='null')return literal(JSON.parse(token.text));
            if(!Object.hasOwn(arities,token.text))return invalid('Unsupported function '+token.text,token.offset);
            const arity=arities[token.text]!;
            let args:Expression[]=[];
            if(accept('(')){
                if(accept(')'))return invalid('Empty function argument list',token.offset);
                args=[expression()];expect(')');
            }
            if(args.length!==arity)return invalid(token.text+' expects '+arity+' argument(s)',token.offset);
            return {kind:'call',name:token.text,args};
        }
        switch(token.text){
            case '.':return (peek().kind==='identifier'||peek().kind==='string')&&peek().offset===token.offset+1?
                property(identity):identity;
            case '(':{const body=expression();expect(')');return body;}
            case '[':{if(accept(']'))return {kind:'array',body:null};const body=expression();expect(']');return {kind:'array',body};}
            case '{':return object();
            default:return invalid('Expected expression',token.offset);
        }
    }
    function object():Expression{
        const fields:Field[]=[];
        if(accept('}'))return {kind:'object',fields};
        do{
            let key:Expression,shorthand:string|undefined;
            if(accept('(')){key=expression();expect(')');}
            else {
                const token=take();
                if(token.kind!=='identifier'&&token.kind!=='string')return invalid('Expected object key (dynamic keys require parentheses)',token.offset);
                shorthand=token.kind==='string'?JSON.parse(token.text):token.text;
                key=literal(shorthand!);
            }
            let fieldValue:Expression;
            if(accept(':')){
                // jq requires parentheses around arithmetic, comma, comparisons
                // and alternatives in field values. A pipe of terms is legal.
                fieldValue=prefix();
                while(accept('|'))fieldValue={kind:'binary',op:'|',left:fieldValue,right:prefix()};
            }else if(shorthand!==undefined)fieldValue={kind:'index',target:identity,key:literal(shorthand)};
            else return invalid('Expected : after computed key',peek().offset);
            fields.push({key,value:fieldValue});
        }while(accept(','));
        expect('}');
        return {kind:'object',fields};
    }
    const result=expression();
    if(peek().kind!=='end')invalid('Unexpected token '+peek().text,peek().offset);
    return result;
}
export function parseQuery(source:string):ErrorsOr<Expression>{
    try{return value(parseTokens(tokens(source)));}
    catch(e){if(isQuerySyntaxError(e)||e instanceof RangeError)return errors('JQ-lite syntax: '+e.message);throw e;}
}
