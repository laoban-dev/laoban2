import {canonicalLocalPath, inspectLocalPath, inspectLocalTarget, readLocalBinaryFile} from '@laoban/filesystem/local';
import type {LocalFileAccess} from './workspace';
export const localFileAccess: LocalFileAccess = {
    canonicalPath: canonicalLocalPath, inspect: inspectLocalTarget, inspectEntry: inspectLocalPath, readBytes: readLocalBinaryFile
};
