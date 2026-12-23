/** Archive behaviour is independent of filesystem and compression mechanisms. */
export interface FileContent { readonly bytes: Uint8Array; readonly modifiedAt: Date }
export interface ArchiveFile extends FileContent { readonly path: string }
export interface FileSource {
    readonly listFiles: (root: string) => Promise<readonly string[]>;
    readonly readFileContent: (root: string, path: string) => Promise<FileContent>;
}
export type ArchiveWriter = (destination: string, files: readonly ArchiveFile[]) => Promise<string>;
export type FindRoot = (directory: string) => Promise<string>;
export type Stage<T> = (operation: () => Promise<T>) => Promise<T>;
export interface ArchiveStages {
    readonly listFiles: Stage<readonly string[]>;
    readonly readFiles: Stage<readonly ArchiveFile[]>;
    readonly readFile: Stage<ArchiveFile>;
    readonly writeArchive: Stage<string>;
}
const run = <T>(operation: () => Promise<T>): Promise<T> => operation();
export const unobservedArchiveStages: ArchiveStages = {listFiles: run, readFiles: run, readFile: run, writeArchive: run};
export function observedArchiveWriter(writer: ArchiveWriter, observe: (files: readonly ArchiveFile[]) => void | Promise<void>): ArchiveWriter {
    return async (destination, files) => {
        const result = await writer(destination, files);
        await observe(files);
        return result;
    };
}
export async function archiveProjectFilesWith(stages: ArchiveStages, source: FileSource, writer: ArchiveWriter, root: string, destination: string): Promise<string> {
    const paths = await stages.listFiles(() => source.listFiles(root));
    const entries = await stages.readFiles(async () => {
        const result: ArchiveFile[] = [];
        for (const path of paths)
            result.push(await stages.readFile(async () => ({...await source.readFileContent(root, path), path})));
        return result;
    });
    return stages.writeArchive(() => writer(destination, entries));
}
export const archiveProjectFiles = (source: FileSource, writer: ArchiveWriter, root: string, destination: string) =>
    archiveProjectFilesWith(unobservedArchiveStages, source, writer, root, destination);
export async function createProjectZipWith(stages: ArchiveStages, findRoot: FindRoot, source: FileSource, writer: ArchiveWriter, directory: string): Promise<string> {
    const root = await findRoot(directory);
    return archiveProjectFilesWith(stages, source, writer, root, root);
}
export const createProjectZip = (findRoot: FindRoot, source: FileSource, writer: ArchiveWriter, directory: string) =>
    createProjectZipWith(unobservedArchiveStages, findRoot, source, writer, directory);
