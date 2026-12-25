import {makeErrorFromException,value} from '@laoban/errors';
import type {ErrorsOr} from '@laoban/errors';
import {stringify} from 'yaml';
import {decodeDocument} from './documents';
import type {DocumentObject,DocumentValue} from './documents';

/** A codec does not own merge policy, template evaluation or filesystem IO. */
export interface StructuredFileFormat {
    readonly parse:(source:string,bytes:Uint8Array)=>ErrorsOr<DocumentValue>;
    readonly serialise:(document:DocumentObject)=>ErrorsOr<Uint8Array>;
}
export type StructuredFileFormats=ReadonlyMap<string,StructuredFileFormat>;

const serialise=(name:string,render:(doc:DocumentObject)=>string)=>(doc:DocumentObject):ErrorsOr<Uint8Array>=>{
    try{return value(new TextEncoder().encode(render(doc)));}
    catch(e){return makeErrorFromException('Serialise '+name,e);}
};
export const jsonFileFormat:StructuredFileFormat={
    parse:(source,bytes)=>decodeDocument(source+'.json',bytes),
    serialise:serialise('json',doc=>JSON.stringify(doc,null,2)+'\n')
};
export const yamlFileFormat:StructuredFileFormat={
    parse:(source,bytes)=>decodeDocument(source+'.yaml',bytes),
    serialise:serialise('yaml',doc=>stringify(doc))
};
/** Fresh registry for each composition root or standalone convenience call. */
export const standardFileFormats=():StructuredFileFormats=>new Map([
    ['json',jsonFileFormat],['yaml',yamlFileFormat]
]);
