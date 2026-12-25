import {value} from '@laoban/errors';
import {parseStructuredDocument,serialiseStructuredDocument} from './documents';
import type {StructuredFileFormat} from './structured-formats';

export const jsonFileFormat:StructuredFileFormat={
    parse:(source,bytes)=>parseStructuredDocument(source,bytes,text=>value(JSON.parse(text))),
    serialise:serialiseStructuredDocument('json',doc=>JSON.stringify(doc,null,2)+'\n')
};
