import type {PathOperations} from '@laoban/filesystem';
import {errors, value, makeErrorFromException, flatMapErrorsOr} from '@laoban/errors';
import type {ErrorsOr} from '@laoban/errors';
import type {ReadBinaryFile} from '@laoban/filesystem';
import type {StructuredFileFormats,StructuredFileFormat,StructuredFileSerialisationOptions,StructuredFieldEdit} from './structured-formats';

export type DocumentValue = null | boolean | number | string | DocumentValue[] | DocumentObject;
export interface DocumentObject {readonly [key: string]: DocumentValue}
export const isDocumentObject = (input: unknown): input is DocumentObject =>
    typeof input === 'object' && input !== null && !Array.isArray(input) &&
    (Object.getPrototypeOf(input) === Object.prototype || Object.getPrototypeOf(input) === null);

function isDocumentValue(input: unknown, ancestors = new Set<object>()): input is DocumentValue {
    if (input === null || typeof input === 'string' || typeof input === 'boolean') return true;
    if (typeof input === 'number') return Number.isFinite(input);
    if (!Array.isArray(input) && !isDocumentObject(input)) return false;
    if (ancestors.has(input)) return false;
    ancestors.add(input);
    const valid = Object.values(input).every(v => isDocumentValue(v, ancestors));
    ancestors.delete(input);
    return valid;
}

/** Shared invariant for every built-in decoder, independent of format selection. */
export function parseStructuredDocument(file:string,bytes:Uint8Array,parse:(text:string)=>ErrorsOr<unknown>):ErrorsOr<DocumentValue>{
    try{
        return flatMapErrorsOr(parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes)),decoded=>
            isDocumentValue(decoded)?value(decoded):errors(file+': expected a finite, acyclic JSON-compatible document'));
    }catch(error){return makeErrorFromException(file+': decode document',error);}
}

export const serialiseStructuredDocument=(name:string,render:(doc:DocumentObject,options?:StructuredFileSerialisationOptions)=>string)=>(doc:DocumentObject,options?:StructuredFileSerialisationOptions):ErrorsOr<Uint8Array>=>{
    try{return value(new TextEncoder().encode(render(doc,options)));}
    catch(error){return makeErrorFromException('Serialise '+name,error);}
};

/** Select by registered extension (case-insensitive); retain legacy YAML fallback. */
function formatForFile(paths:Pick<PathOperations,'extname'>,file:string,formats:StructuredFileFormats):ErrorsOr<StructuredFileFormat>{
    const name=paths.extname(file).slice(1).toLowerCase();
    const codec=formats.get(name)||formats.get('yaml');
    return codec?value(codec):errors(file+': no structured file format registered for '+(name||'extensionless document'));
}

export function decodeDocument(paths:Pick<PathOperations,'extname'>,file:string,bytes:Uint8Array,formats:StructuredFileFormats):ErrorsOr<DocumentValue>{
    return flatMapErrorsOr(formatForFile(paths,file,formats),codec=>codec.parse(file,bytes));
}

export function encodeDocument(paths:Pick<PathOperations,'extname'>,file:string,doc:DocumentObject,formats:StructuredFileFormats,options?:StructuredFileSerialisationOptions):ErrorsOr<Uint8Array>{
    return flatMapErrorsOr(formatForFile(paths,file,formats),codec=>codec.serialise(doc,options));
}

/** Edit only named fields in authored configuration using the registered
 * document codec. Refuse if it cannot preserve the existing document. */
export function editDocumentFields(paths:Pick<PathOperations,'extname'>,file:string,bytes:Uint8Array,edits:readonly StructuredFieldEdit[],formats:StructuredFileFormats):ErrorsOr<Uint8Array>{
    return flatMapErrorsOr(formatForFile(paths,file,formats),codec=>codec.editFields?
        codec.editFields(file,bytes,edits):errors(file+': structured format does not support scoped edits'));
}

export async function readLocalDocument(paths:Pick<PathOperations,'extname'>,read:ReadBinaryFile,file:string,formats:StructuredFileFormats):Promise<ErrorsOr<DocumentValue>>{
    let bytes:Uint8Array;
    try{bytes=await read(file);}
    catch(error){return makeErrorFromException('Read configuration '+file,error);}
    return decodeDocument(paths,file,bytes,formats);
}
