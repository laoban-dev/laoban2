import {realpath} from 'node:fs/promises';
import {join} from 'node:path';
import type {ReadDirectoryEntries, ReadTextFile} from '@laoban/filesystem';
import {allFiles, emptyRules, gitFilter, laobanFilter, noFilter, projectDefaults, readDirectoryForWalking, walkDirectory} from '@laoban/directory-walker';
import type {FileSelector, WalkProjectFilesWith} from '@laoban/directory-walker';

export function createLocalWalker(readLocalDirectoryEntries: ReadDirectoryEntries, readLocalTextFile: ReadTextFile) {
    async function localReaders(root: string) {
        const canonical = await realpath(root);
        return {
            read: readDirectoryForWalking(relative => readLocalDirectoryEntries(join(canonical, ...relative.split('/')))),
            text: (relative: string) => readLocalTextFile(join(canonical, ...relative.split('/')))
        };
    }
    async function walkAllFiles(selector: FileSelector, root: string): Promise<string[]> {
        const {read} = await localReaders(root);
        return walkDirectory(read, noFilter, selector, undefined);
    }
    async function walkGitFiles(selector: FileSelector, root: string): Promise<string[]> {
        const {read, text} = await localReaders(root);
        return walkDirectory(read, gitFilter(text), selector, emptyRules);
    }
    const walkProjectFilesWith: WalkProjectFilesWith = async (decorate, selector, root) => {
        const {read, text} = await localReaders(root);
        return walkDirectory(read, decorate(laobanFilter(text)), selector, projectDefaults);
    };
    const walkProjectFiles = (selector: FileSelector, root: string) => walkProjectFilesWith(s => s, selector, root);
    const listProjectFiles = (root: string) => walkProjectFiles(allFiles, root);

    return {walkAllFiles, walkGitFiles, walkProjectFilesWith, walkProjectFiles, listProjectFiles};
}
