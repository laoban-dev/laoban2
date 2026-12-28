import {errors, value, makeErrorFromException, flatMapErrorsOrK, flatMapErrorsOr, isErrors} from '@laoban/errors';
import type {ErrorsOr} from '@laoban/errors';
import type {CanonicalPath, PathOperations, InspectPath, ReadBinaryFile, ReadDirectoryEntries} from '@laoban/filesystem';

export type {PathOperations} from '@laoban/filesystem';

export interface LocalFileAccess {
    readonly paths:PathOperations;
    readonly canonicalPath: CanonicalPath;
    /** Comparison key for a canonical path, including host case semantics. */
    readonly pathIdentity: (path:string)=>string;
    readonly inspect: InspectPath;
    /** Non-following entry inspection for template sources; legacy ports may supply inspect with the same semantics. */
    readonly inspectEntry?: InspectPath;
    readonly readDirectoryEntries?: ReadDirectoryEntries;
    readonly readBytes: ReadBinaryFile;
}
export const workspaceMarker = (paths:Pick<PathOperations,'join'>,directory: string,...parts:string[]): string => paths.join(directory, '.laoban',...parts);

/** A caller must identify an existing directory; never silently fall upward from a missing path. */
export async function resolveProjectDirectory(files: LocalFileAccess, directory: string): Promise<ErrorsOr<string>> {
    if (!directory.length) return errors('Project directory must not be empty');
    try {
        if (await files.inspect(directory) !== 'directory')
            return errors('Project directory does not exist or is not a directory: ' + directory);
        return value(await files.canonicalPath(directory));
    } catch (error) { return makeErrorFromException('Identify project directory ' + directory, error); }
}

/** The nearest marker wins, whether or not its configuration exists. No marker
 * is a valid result for callers such as help that do not require a workspace. */
export async function findOptionalWorkspaceRoot(files: LocalFileAccess, current: string): Promise<ErrorsOr<string|undefined>> {
    const resolved = await resolveProjectDirectory(files, current);
    if (isErrors(resolved)) return resolved;
    try {
        let directory = resolved.value;
        for (;;) {
            if (await files.inspect(workspaceMarker(files.paths,directory)) === 'directory') return value(directory);
            const parent = files.paths.dirname(directory);
            if (parent === directory) return value(undefined);
            directory = parent;
        }
    } catch (error) { return makeErrorFromException('Find workspace above ' + current, error); }
}

export async function findWorkspaceRoot(files: LocalFileAccess, current: string): Promise<ErrorsOr<string>> {
    return flatMapErrorsOr(await findOptionalWorkspaceRoot(files,current), root =>
        root===undefined?errors('No .laoban directory found above ' + current):value(root));
}

export async function findConfigFile(files: LocalFileAccess, current: string): Promise<ErrorsOr<string>> {
    return flatMapErrorsOrK(await findWorkspaceRoot(files, current), async root => {
        const path = workspaceMarker(files.paths,root,'laoban.yaml');
        try {
            return await files.inspect(path) === 'file'
                ? value(await files.canonicalPath(path)) : errors('Missing workspace configuration: ' + path);
        } catch (error) { return makeErrorFromException('Identify configuration ' + path, error); }
    });
}
