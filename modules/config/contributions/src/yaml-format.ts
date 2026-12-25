import {errors,value} from '@laoban/errors';
import {parseDocument,stringify} from 'yaml';
import {parseStructuredDocument,serialiseStructuredDocument} from './documents';
import type {StructuredFileFormat} from './structured-formats';

export const yamlFileFormat:StructuredFileFormat={
    parse:(source,bytes)=>parseStructuredDocument(source,bytes,text=>{
        const document=parseDocument(text,{schema:'core',strict:true,uniqueKeys:true,stringKeys:true});
        if(document.errors.length||document.warnings.length)
            return errors(...[...document.errors,...document.warnings].map(issue=>source+': '+issue.message));
        return value(document.toJS({maxAliasCount:100}));
    }),
    serialise:serialiseStructuredDocument('yaml',(doc,options)=>options?.quoteStrings?
        stringify(doc,{defaultStringType:'QUOTE_DOUBLE',defaultKeyType:'PLAIN',lineWidth:0}):stringify(doc))
};
