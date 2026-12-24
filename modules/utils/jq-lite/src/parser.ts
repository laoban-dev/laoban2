import {errors,value} from '@laoban/errors';
import type {ErrorsOr} from '@laoban/errors';
import {identity,literal} from './ast';
import type {BinaryOperator,Expression,Field} from './ast';

type Token={readonly kind:'symbol'|'identifier'|'number'|'string'|'end';readonly text:string;readonly offset:number};
class QuerySyntaxError extends Error {}
const invalid=(message:string,offset:number):never=>{throw new QuerySyntaxError(message+' at column '+(offset+1));};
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
class Parser{
    private cursor=0;
    constructor(private readonly input:readonly Token[]){}
    private peek():Token{return this.input[this.cursor]!;}
    private take():Token{return this.input[this.cursor++]!;}
    private accept(text:string):boolean{
        if(this.peek().text!==text||this.peek().kind==='end')return false;
        this.take();return true;
    }
    private expect(text:string):void{if(!this.accept(text))invalid('Expected '+text,this.peek().offset);}
    parse():Expression{
        const result=this.expression();
        if(this.peek().kind!=='end')invalid('Unexpected token '+this.peek().text,this.peek().offset);
        return result;
    }
    private expression(min=1):Expression{
        let left=this.prefix();
        while(true){
            const next=this.peek(),op=next.text as BinaryOperator;
            const rank=(next.kind==='symbol'||next.kind==='identifier')&&Object.hasOwn(precedence,op)?precedence[op]:undefined;
            if(rank===undefined||rank<min)break;
            this.take();
            const right=this.expression(rank+(op==='|'||op==='//'?0:1));
            left={kind:'binary',op,left,right};
        }
        return left;
    }
    private prefix():Expression{
        if(this.accept('-'))return {kind:'negate',operand:this.prefix()};
        let result=this.primary();
        while(true){
            if(this.accept('[')){
                if(this.accept(']'))result={kind:'iterate',target:result};
                else {const key=this.expression();this.expect(']');result={kind:'index',target:result,key};}
            }else if(this.accept('.')){
                result=this.property(result);
            }else return result;
        }
    }
    private property(target:Expression):Expression{
        const key=this.take();
        if(key.kind!=='identifier'&&key.kind!=='string')return invalid('Expected property name',key.offset);
        return {kind:'index',target,key:literal(key.kind==='string'?JSON.parse(key.text):key.text)};
    }
    private primary():Expression{
        const token=this.take();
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
            if(this.accept('(')){
                if(this.accept(')'))return invalid('Empty function argument list',token.offset);
                args=[this.expression()];this.expect(')');
            }
            if(args.length!==arity)return invalid(token.text+' expects '+arity+' argument(s)',token.offset);
            return {kind:'call',name:token.text,args};
        }
        switch(token.text){
            case '.':return (this.peek().kind==='identifier'||this.peek().kind==='string')&&this.peek().offset===token.offset+1?
                this.property(identity):identity;
            case '(':{const body=this.expression();this.expect(')');return body;}
            case '[':{if(this.accept(']'))return {kind:'array',body:null};const body=this.expression();this.expect(']');return {kind:'array',body};}
            case '{':return this.object();
            default:return invalid('Expected expression',token.offset);
        }
    }
    private object():Expression{
        const fields:Field[]=[];
        if(this.accept('}'))return {kind:'object',fields};
        do{
            let key:Expression,shorthand:string|undefined;
            if(this.accept('(')){key=this.expression();this.expect(')');}
            else {
                const token=this.take();
                if(token.kind!=='identifier'&&token.kind!=='string')return invalid('Expected object key (dynamic keys require parentheses)',token.offset);
                shorthand=token.kind==='string'?JSON.parse(token.text):token.text;
                key=literal(shorthand!);
            }
            let expression:Expression;
            if(this.accept(':')){
                // jq requires parentheses around arithmetic, comma, comparisons
                // and alternatives in field values. A pipe of terms is legal.
                expression=this.prefix();
                while(this.accept('|'))expression={kind:'binary',op:'|',left:expression,right:this.prefix()};
            }else if(shorthand!==undefined)expression={kind:'index',target:identity,key:literal(shorthand)};
            else return invalid('Expected : after computed key',this.peek().offset);
            fields.push({key,value:expression});
        }while(this.accept(','));
        this.expect('}');
        return {kind:'object',fields};
    }
}
export function parseQuery(source:string):ErrorsOr<Expression>{
    try{return value(new Parser(tokens(source)).parse());}
    catch(e){if(e instanceof QuerySyntaxError||e instanceof RangeError)return errors('JQ-lite syntax: '+e.message);throw e;}
}
