import {loadWorkspace} from './load-workspace';
import {standardExecutorSyntax} from '@laoban/script-config';
import type {ExecutorSyntax} from '@laoban/script-config';
import {matchingFileName} from '@laoban/directory-walker';
import type {WalkProjectFilesWith} from '@laoban/directory-walker';
import {makeErrorFromException, value} from '@laoban/errors';
import {readLocalDocument, workspaceMarker} from '@laoban/config-discovery';
import type {LocalFileAccess,StructuredFileFormats} from '@laoban/config-discovery';
import {moduleDetailsName} from './discovery';
import type {ModuleSource} from './discovery';
import {resolveModuleMetadata} from './module-metadata';
import {discoverProject} from './project';

export function localModuleSource(files: LocalFileAccess, walkProjectFilesWith: WalkProjectFilesWith,formats:StructuredFileFormats): ModuleSource {
    return {
        async findModuleFiles(root) {
            try {
                return value(await walkProjectFilesWith(strategy => async (rules, directory, contents) => {
                    // The walker's paths are relative POSIX paths. Root is the empty string.
                    if (directory && await files.inspect(workspaceMarker(files.paths,files.paths.join(root, ...directory.split('/')))) === 'directory')
                        return {keepFiles: [], descendInto: [], childRules: rules};
                    return strategy(rules,directory,contents);
                }, matchingFileName(moduleDetailsName), root));
            } catch (error) { return makeErrorFromException('Discover modules in ' + root, error); }
        },
        resolveModuleMetadata:(file,authored)=>resolveModuleMetadata(files,formats,file,authored),
        readModuleDocument: file => readLocalDocument(files.paths,files.readBytes,file,formats)
    };
}
export function createLocalModuleServices(localFileAccess: LocalFileAccess, walkProjectFilesWith: WalkProjectFilesWith,formats:StructuredFileFormats) {
    const source=localModuleSource(localFileAccess,walkProjectFilesWith,formats);
    return {
        discoverLocalProject: (directory: string) => discoverProject(localFileAccess, source, directory,formats),
        loadLocalWorkspace: (directory: string, syntax: ExecutorSyntax = standardExecutorSyntax) =>
            loadWorkspace(localFileAccess, source, directory,formats,syntax)
    };
}
