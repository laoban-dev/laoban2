import {allFiles, observeDirectoryStrategy} from '@laoban/directory-walker';
import type {WalkProjectFilesWith} from '@laoban/directory-walker';
import {createProjectZipWith, observedArchiveWriter} from '@laoban/zip';
import type {ArchiveStages, FindRoot, FileSource, ArchiveWriter} from '@laoban/zip';
import {debugMessage, increment, logMessage, withMetrics, withProfiling} from '@laoban/observability';
import type {ExecutionContext} from '@laoban/observability';

export async function observedZip(context: ExecutionContext, directory: string, walkProjectFilesWith:WalkProjectFilesWith, findRoot: FindRoot, localFiles:(enumerate:FileSource['listFiles'])=>FileSource, zipWriter:(clock:()=>Date)=>ArchiveWriter): Promise<string> {
    const filesMetrics = context.metrics('files'), zipMetrics = context.metrics('zip');
    const filesProfiler = context.profiling('files'), zipProfiler = context.profiling('zip');
    const stages: ArchiveStages = {
        listFiles: operation => withProfiling(context.clock, filesProfiler, 'files.walk', operation)(),
        readFiles: operation => withProfiling(context.clock, filesProfiler, 'files.read', operation)(),
        readFile: operation => withProfiling(context.clock, filesProfiler, 'files.read.file', operation)(),
        writeArchive: operation => withProfiling(context.clock, zipProfiler, 'zip.write', operation)()
    };
    const source = localFiles(root => walkProjectFilesWith(strategy => filesMetrics.enabled
        ? observeDirectoryStrategy((_path, contents, decision) => {
            increment(filesMetrics, 'files.directories.visited');
            increment(filesMetrics, 'files.directories.ignored', contents.directories.length - decision.descendInto.length);
            increment(filesMetrics, 'files.ignored', contents.files.length - decision.keepFiles.length);
        }, strategy) : strategy, allFiles, root));
    const writer = zipWriter(context.clock.currentTime);
    const observedWriter = zipMetrics.enabled ? observedArchiveWriter(writer, files => increment(zipMetrics, 'zip.files.zipped', files.length)) : writer;
    debugMessage(context, 'zip', () => 'Creating project archive from ' + directory);
    debugMessage(context, 'files', () => 'Selecting project files from ' + directory);
    const operation = () => createProjectZipWith(stages, findRoot, source, observedWriter, directory);
    return withProfiling(context.clock, zipProfiler, 'zip.total', withMetrics(zipMetrics, 'zip', () => true, operation))();
}
export async function zipCommand(context: ExecutionContext, directory: string, walkProjectFilesWith:WalkProjectFilesWith, findRoot:FindRoot, localFiles:(enumerate:FileSource['listFiles'])=>FileSource, zipWriter:(clock:()=>Date)=>ArchiveWriter): Promise<void> {
    logMessage(context, await observedZip(context, directory, walkProjectFilesWith,findRoot,localFiles,zipWriter));
}
