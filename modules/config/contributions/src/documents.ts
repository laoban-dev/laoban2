import {extname} from 'node:path';
import {parseDocument} from 'yaml';
import {errors, value, makeErrorFromException} from '@laoban/errors';
import type {ErrorsOr} from '@laoban/errors';
import type {ReadBinaryFile} from '@laoban/filesystem';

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

/** Decode JSON strictly by extension; YAML otherwise. Return only JSON-compatible values. */
export function decodeDocument(file: string, bytes: Uint8Array): ErrorsOr<DocumentValue> {
    try {
        const text = new TextDecoder('utf-8', {fatal: true}).decode(bytes);
        let decoded: unknown;
        if (extname(file).toLowerCase() === '.json') decoded = JSON.parse(text);
        else {
            const document = parseDocument(text, {schema: 'core', strict: true, uniqueKeys: true, stringKeys: true});
            if (document.errors.length || document.warnings.length)
                return errors(...[...document.errors, ...document.warnings].map(issue => file + ': ' + issue.message));
            decoded = document.toJS({maxAliasCount: 100});
        }
        return isDocumentValue(decoded) ? value(decoded) : errors(file + ': expected a finite, acyclic JSON-compatible document');
    } catch (error) {
        return makeErrorFromException(file + ': decode document', error);
    }
}

export async function readLocalDocument(read: ReadBinaryFile, file: string): Promise<ErrorsOr<DocumentValue>> {
    let bytes: Uint8Array;
    try { bytes = await read(file); }
    catch (error) { return makeErrorFromException('Read configuration ' + file, error); }
    return decodeDocument(file, bytes);
}
