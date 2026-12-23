import {lstat, readdir, readFile} from 'node:fs/promises';
import type {Dirent, Stats} from 'node:fs';
import type {DirectoryEntry, EntryKind, InspectPath, ReadBinaryFile, ReadDirectoryEntries, ReadTextFile} from './index.js';

function kind(entry: Dirent | Stats): EntryKind {
    if (entry.isSymbolicLink()) return 'symlink';
    if (entry.isFile()) return 'file';
    if (entry.isDirectory()) return 'directory';
    return 'other';
}
export const readLocalDirectoryEntries: ReadDirectoryEntries = async directory =>
    (await readdir(directory, {withFileTypes: true}))
        .map((entry): DirectoryEntry => ({name: entry.name, kind: kind(entry)}))
        .sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);

export const readLocalTextFile: ReadTextFile = path => readFile(path, 'utf8');
export const readLocalBinaryFile: ReadBinaryFile = path => readFile(path);
export const inspectLocalPath: InspectPath = async path => {
    // ENOENT is the only expected missing-path result; permission/IO failures propagate.
    try { return kind(await lstat(path)); }
    catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
        throw error;
    }
};
