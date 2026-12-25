import {loadWorkspace} from './load-workspace';
import {standardExecutorSyntax} from '@laoban/script-config';
import type {ExecutorSyntax} from '@laoban/script-config';
import {join} from 'node:path';
import {matchingFileName} from '@laoban/directory-walker';
import type {WalkProjectFilesWith} from '@laoban/directory-walker';
import {makeErrorFromException, value} from '@laoban/errors';
import {readLocalDocument, workspaceMarker, standardFileFormats} from '@laoban/config-discovery';
import type {LocalFileAccess,StructuredFileFormats} from '@laoban/config-discovery';
import {moduleDetailsName} from './discovery';
import type {ModuleSource} from './discovery';
import {discoverProject} from './project';

export function localModuleSource(files: LocalFileAccess, walkProjectFilesWith: WalkProjectFilesWith): ModuleSource {
    return {
        async findModuleFiles(root) {
            try {
                return value(await walkProjectFilesWith(strategy => async (rules, directory, contents) => {
                    // The walker's paths are relative POSIX paths. Root is the empty string.
                    if (directory && await files.inspect(workspaceMarker(join(root, ...directory.split('/')))) === 'directory')
                        return {keepFiles: [], descendInto: [], childRules: rules};
                    return strategy(rules,directory,contents);
                }, matchingFileName(moduleDetailsName), root));
            } catch (error) { return makeErrorFromException('Discover modules in ' + root, error); }
        },
        readModuleDocument: file => readLocalDocument(files.readBytes,file)
    };
}
export function createLocalModuleServices(localFileAccess: LocalFileAccess, walkProjectFilesWith: WalkProjectFilesWith) {
    const source=localModuleSource(localFileAccess,walkProjectFilesWith);
    return {
        discoverLocalProject: (directory: string) => discoverProject(localFileAccess, source, directory),
        loadLocalWorkspace: (directory: string, syntax: ExecutorSyntax = standardExecutorSyntax, formats:StructuredFileFormats=standardFileFormats()) =>
            loadWorkspace(localFileAccess, source, directory, syntax,undefined,formats)
    };
}

export * from './git-changes';
