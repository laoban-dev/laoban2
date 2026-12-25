import {errors,value,makeErrorFromException} from '@laoban/errors';
import {parseDocument,stringify} from 'yaml';
import {parseStructuredDocument,serialiseStructuredDocument} from '@laoban/config-discovery';
import type {StructuredFileFormat} from '@laoban/config-discovery';

export const yamlFileFormat:StructuredFileFormat={
    parse:(source,bytes)=>parseStructuredDocument(source,bytes,text=>{
        const document=parseDocument(text,{schema:'core',strict:true,uniqueKeys:true,stringKeys:true});
        if(document.errors.length||document.warnings.length)
            return errors(...[...document.errors,...document.warnings].map(issue=>source+': '+issue.message));
        return value(document.toJS({maxAliasCount:100}));
    }),
    editFields:(source,bytes,edits)=>{
        try{
            const document=parseDocument(new TextDecoder('utf-8',{fatal:true}).decode(bytes),
                {schema:'core',strict:true,uniqueKeys:true,stringKeys:true});
            if(document.errors.length||document.warnings.length)
                return errors(...[...document.errors,...document.warnings].map(issue=>source+': '+issue.message));
            for(const {path,value} of edits)document.setIn([...path],value);
            return value(new TextEncoder().encode(document.toString()));
        }catch(e){return makeErrorFromException('Edit '+source,e);}
    },
    serialise:serialiseStructuredDocument('yaml',(doc,options)=>options?.quoteStrings?
        stringify(doc,{defaultStringType:'QUOTE_DOUBLE',defaultKeyType:'PLAIN',lineWidth:0}):stringify(doc))
};
