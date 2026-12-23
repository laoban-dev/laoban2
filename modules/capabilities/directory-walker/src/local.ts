import {realpath} from 'node:fs/promises';
import {join} from 'node:path';
import {readLocalDirectoryEntries, readLocalTextFile} from 'laoban-filesystem/local';
import {allFiles, emptyRules, gitFilter, laobanFilter, noFilter, projectDefaults, readDirectoryForWalking, walkDirectory} from './index.js';
import type {DirectoryStrategy, FileSelector, FilterRules} from './index.js';

async function localReaders(root: string) {
    const canonical = await realpath(root);
    return {
        read: readDirectoryForWalking(relative => readLocalDirectoryEntries(join(canonical, ...relative.split('/')))),
        text: (relative: string) => readLocalTextFile(join(canonical, ...relative.split('/')))
    };
}
export async function walkAllFiles(selector: FileSelector, root: string): Promise<string[]> {
    const {read} = await localReaders(root);
    return walkDirectory(read, noFilter, selector, undefined);
}
export async function walkGitFiles(selector: FileSelector, root: string): Promise<string[]> {
    const {read, text} = await localReaders(root);
    return walkDirectory(read, gitFilter(text), selector, emptyRules);
}
export async function walkProjectFilesWith(
    decorate: (strategy: DirectoryStrategy<FilterRules>) => DirectoryStrategy<FilterRules>,
    selector: FileSelector, root: string
): Promise<string[]> {
    const {read, text} = await localReaders(root);
    return walkDirectory(read, decorate(laobanFilter(text)), selector, projectDefaults);
}
export const walkProjectFiles = (selector: FileSelector, root: string) => walkProjectFilesWith(s => s, selector, root);
export const listProjectFiles = (root: string) => walkProjectFiles(allFiles, root);
