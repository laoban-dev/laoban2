import {allFiles, observeDirectoryStrategy} from '@laoban/directory-walker';
import type {WalkProjectFilesWith} from '@laoban/directory-walker';
import {createProjectZipWith, observedArchiveWriter} from '@laoban/zip';
import type {ArchiveStages, FindRoot, FileSource, ArchiveWriter} from '@laoban/zip';
import {debugMessage, increment, logMessage, withMetrics, withProfiling} from '@laoban/observability';
import type {ExecutionContext} from '@laoban/observability';

export type ReviewRevision={readonly kind:'repository';readonly commitSha:string|null;readonly dirty:boolean;readonly changedFiles:readonly string[]}|{readonly kind:'unavailable';readonly reason:string};
export type ReviewSnapshot=(root:string)=>Promise<ReviewRevision>;
const reviewMetadata=(snapshot:ReviewRevision)=>snapshot.kind==='repository'
    ?{version:1,kind:snapshot.kind,commitSha:snapshot.commitSha,dirty:snapshot.dirty,changedFiles:snapshot.changedFiles}
    :{version:1,kind:snapshot.kind,reason:snapshot.reason};
export async function observedZip(context: ExecutionContext, directory: string, walkProjectFilesWith:WalkProjectFilesWith, findRoot: FindRoot, localFiles:(enumerate:FileSource['listFiles'])=>FileSource, zipWriter:(clock:()=>Date)=>ArchiveWriter,reviewSnapshot?:ReviewSnapshot): Promise<string> {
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
    const nativeWriter=zipWriter(context.clock.currentTime);
    let initial:ReviewRevision|undefined;
    const locate:FindRoot=async directory=>{
        const root=await findRoot(directory);
        if(reviewSnapshot)initial=await reviewSnapshot(root);
        return root;
    };
    const writer:ArchiveWriter=async(root,files)=>{
        if(!reviewSnapshot||!initial)return nativeWriter(root,files);
        const metadata=reviewMetadata(initial),final=reviewMetadata(await reviewSnapshot(root));
        if(JSON.stringify(metadata)!==JSON.stringify(final))throw Error('Git revision or working-tree status changed during archive acquisition; retry zip');
        const path='.laoban/review.json';
        if(files.some(f=>f.path===path))throw Error('Reserved review metadata path exists: '+path);
        return nativeWriter(root,[...files,{path,bytes:new TextEncoder().encode(JSON.stringify(metadata,null,2)+'\n'),modifiedAt:context.clock.currentTime()}]);
    };
    const observedWriter = zipMetrics.enabled ? observedArchiveWriter(writer, files => increment(zipMetrics, 'zip.files.zipped', files.length)) : writer;
    debugMessage(context, 'zip', () => 'Creating project archive from ' + directory);
    debugMessage(context, 'files', () => 'Selecting project files from ' + directory);
    const operation = () => createProjectZipWith(stages, locate, source, observedWriter, directory);
    return withProfiling(context.clock, zipProfiler, 'zip.total', withMetrics(zipMetrics, 'zip', () => true, operation))();
}
export async function zipCommand(context: ExecutionContext, directory: string, walkProjectFilesWith:WalkProjectFilesWith, findRoot:FindRoot, localFiles:(enumerate:FileSource['listFiles'])=>FileSource, zipWriter:(clock:()=>Date)=>ArchiveWriter,reviewSnapshot?:ReviewSnapshot): Promise<void> {
    logMessage(context, await observedZip(context, directory, walkProjectFilesWith,findRoot,localFiles,zipWriter,reviewSnapshot));
}
