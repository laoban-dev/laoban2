import type {ErrorsOr} from '@laoban/errors';
import type {DocumentObject,DocumentValue} from './documents';
import {jsonFileFormat} from './json-format';
import {yamlFileFormat} from './yaml-format';

/** A codec does not own merge policy, template evaluation or filesystem IO. */
export interface StructuredFileSerialisationOptions {readonly quoteStrings?:boolean}
export interface StructuredFieldEdit {readonly path:readonly string[];readonly value:DocumentValue}
export interface StructuredFileFormat {
    readonly parse:(source:string,bytes:Uint8Array)=>ErrorsOr<DocumentValue>;
    readonly serialise:(document:DocumentObject,options?:StructuredFileSerialisationOptions)=>ErrorsOr<Uint8Array>;
    readonly editFields?:(source:string,bytes:Uint8Array,edits:readonly StructuredFieldEdit[])=>ErrorsOr<Uint8Array>;
}
export type StructuredFileFormats=ReadonlyMap<string,StructuredFileFormat>;

/** The only production registration list. Add a codec here, not in consumers. */
export const standardFileFormats=():StructuredFileFormats=>new Map([
    ['json',jsonFileFormat],['yaml',yamlFileFormat]
]);
export {jsonFileFormat,yamlFileFormat};
