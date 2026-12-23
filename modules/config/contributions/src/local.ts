import {canonicalLocalPath, inspectLocalTarget, readLocalBinaryFile} from 'laoban-filesystem/local';
import type {LocalFileAccess} from './workspace.js';
export const localFileAccess: LocalFileAccess = {
    canonicalPath: canonicalLocalPath, inspect: inspectLocalTarget, readBytes: readLocalBinaryFile
};
