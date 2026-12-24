import {errors,value} from '@laoban/errors';
import type {ErrorsOr} from '@laoban/errors';
import type {JsonObject,JsonValue} from '@laoban/records';

export interface GrepField {
    readonly pattern:string;
    readonly operation:'lines'|'count'|'none'|'exists'|'single';
    readonly group?:number;
    readonly type?:'number';
    readonly scale?:number;
}
export type GrepSpec=Readonly<Record<string,GrepField>>;
export type GrepQuery=(text:string)=>ErrorsOr<JsonObject>;
const object=(v:unknown):v is Record<string,unknown>=>v!==null&&typeof v==='object'&&!Array.isArray(v);
/** Compile once; match each line independently, including CRLF inputs.
 * Dotted output keys construct objects. A single match is required for scalar extraction. */
export function compileGrep(spec:unknown):ErrorsOr<GrepQuery>{
    if(!object(spec)||!Object.keys(spec).length)return errors('Expected nonempty extraction object');
    const fields:{path:string[];regex:RegExp;field:GrepField}[]=[];
    for(const [key,raw] of Object.entries(spec)){
        const path=key.split('.');
        if(path.some(k=>!k||['__proto__','prototype','constructor'].includes(k)))return errors('Invalid output path: '+key);
        if(fields.some(f=>f.path.every((v,i)=>path[i]===v)||path.every((v,i)=>f.path[i]===v)))return errors('Conflicting output path: '+key);
        if(!object(raw)||Object.keys(raw).some(k=>!['pattern','operation','group','type','scale'].includes(k))||typeof raw.pattern!=='string'||
            !['lines','count','none','exists','single'].includes(String(raw.operation)))return errors('Invalid grep field: '+key);
        if(raw.group!==undefined&&(raw.operation!=='single'&&raw.operation!=='lines'||typeof raw.group!=='number'||!Number.isSafeInteger(raw.group)||raw.group<0))return errors('Invalid group: '+key);
        if(raw.type!==undefined&&(raw.type!=='number'||raw.operation!=='single'))return errors('Invalid conversion: '+key);
        if(raw.scale!==undefined&&(raw.type!=='number'||typeof raw.scale!=='number'||!Number.isFinite(raw.scale)))return errors('Invalid scale: '+key);
        try{fields.push({path,regex:new RegExp(raw.pattern),field:raw as unknown as GrepField});}
        catch(e){return errors(key+': '+String(e));}
    }
    return value(text=>{
        const lines=text.split(/\r\n|\n|\r/);if(lines.at(-1)==='')lines.pop();
        const result:Record<string,JsonValue>={};
        for(const {path,regex,field} of fields){
            const matches=lines.flatMap(line=>{const m=regex.exec(line);return m?[{line,m}]:[];});
            const key=path.join('.');
            const captures=()=>matches.map(({line,m})=>field.group===undefined?line:m[field.group]);
            let extracted:JsonValue;
            switch(field.operation){
                case 'count':extracted=matches.length;break;
                case 'none':extracted=matches.length===0;break;
                case 'exists':extracted=matches.length>0;break;
                case 'lines':{const c=captures();if(c.some(v=>v===undefined))return errors(key+': capture missing');extracted=c as string[];break;}
                case 'single':{
                    const c=captures();if(c.length!==1||c[0]===undefined)return errors(key+': expected one captured match, got '+c.length);
                    extracted=c[0];
                    if(field.type==='number'){
                        if(!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(extracted.trim()))return errors(key+': expected number');
                        extracted=Number(extracted)*(field.scale??1);
                        if(!Number.isFinite(extracted))return errors(key+': nonfinite number');
                    }
                    break;
                }
            }
            let parent=result;
            for(const part of path.slice(0,-1)){if(!Object.hasOwn(parent,part))parent[part]={};parent=parent[part] as Record<string,JsonValue>;}
            parent[path.at(-1)!]=extracted;
        }
        return value(result);
    });
}
