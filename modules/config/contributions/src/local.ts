import {canonicalLocalPath, inspectLocalPath, inspectLocalTarget, readLocalBinaryFile, readLocalDirectoryEntries} from '@laoban/filesystem/local';
import type {LocalFileAccess} from './workspace';
export const localFileAccess: LocalFileAccess = {
    canonicalPath: canonicalLocalPath, inspect: inspectLocalTarget, inspectEntry: inspectLocalPath, readBytes: readLocalBinaryFile, readDirectoryEntries: readLocalDirectoryEntries
};
