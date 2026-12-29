import {errors,value,isErrors,makeErrorFromException} from '@laoban/errors';
import type {ErrorsOr} from '@laoban/errors';
import {compileReportExtract} from '@laoban/script-config';
import {target} from '@laoban/execution';
import type {ExecutionResult,OutputSink} from '@laoban/execution';
import type {ResultDefinition} from '@laoban/script-config';
import type {ObservationIdentity,ObservationStore,ObservationClock,StatusRecord} from '@laoban/session';
import type {FileAccess} from '@laoban/execution';
import type {ReadTextFile} from '@laoban/filesystem';
import {reportObservation} from './report-observation';
export type ReportAccess=FileAccess & {readonly readText:ReadTextFile};

export interface ReportTarget {
    readonly definition:Extract<ResultDefinition,{file:string}>;
    readonly directory:string;
    readonly archiveRoot?:string;
    readonly ownerDirectory?:string;
    readonly identity:ObservationIdentity;
}
const archiveTarget=async(access:ReportAccess,r:ReportTarget)=>{
    if(!r.definition.archive||!r.archiveRoot)return errors('Missing report archive root or path');
    if(!r.definition.archive.startsWith('.laoban/results/'))return errors('Archive must be beneath .laoban/results');
    return target(access,r.archiveRoot,r.definition.archive);
};
const describe=(r:ReportTarget)=>r.identity.directory+'/'+r.definition.file;
const send=(sink:OutputSink,text:string)=>sink({channel:'stdout',content:new TextEncoder().encode(text)});
/** Preflight every declared file before deleting any, then remove only explicitly
 * managed reports. Reuse the portable file executor's path and link checks. */
export async function prepareReports(access:ReportAccess,reports:readonly ReportTarget[]):Promise<ErrorsOr<void>>{
    try{
        const removals=new Set<string>();
        for(const r of reports){
            const info=await target(access,r.directory,r.definition.file);
            if(isErrors(info))return info;
            if(info.value.kind!==undefined&&info.value.kind!=='file')return errors('Not a regular report file: '+info.value.path);
            if(r.definition.clean&&info.value.kind==='file')removals.add(info.value.path);
            if(r.definition.archive){
                const archive=await archiveTarget(access,r);
                if(isErrors(archive))return archive;
                if(archive.value.path===info.value.path)return errors('Archive overlaps report: '+info.value.path);
                if(archive.value.kind!==undefined&&archive.value.kind!=='file')return errors('Not a regular archive file: '+archive.value.path);
                // Clear selected previous archives even if the producer never starts.
                if(archive.value.kind==='file')removals.add(archive.value.path);
            }
        }
        for(const path of removals)await access.remove(path,'file');
        return value(undefined);
    }catch(e){return makeErrorFromException('Prepare reports',e);}
}
interface ReportCollection {
    readonly access:ReportAccess;
    readonly store:ObservationStore;
    readonly clock:ObservationClock;
    readonly sink:OutputSink;
    readonly commandSucceeded:boolean;
    readonly evidence:string[];
    readonly archives:Map<string,ReportTarget>;
    readonly onStatus:((record:StatusRecord)=>void)|undefined;
    readonly onIncomplete:((message:string)=>void)|undefined;
}

async function missingReport(collection:ReportCollection,r:ReportTarget):Promise<void>{
    const message=describe(r)+': report missing (no observation recorded)';
    if(!collection.commandSucceeded||!r.definition.optional)collection.onIncomplete?.(message);
    await send(collection.sink,message+'\n');
    if(collection.commandSucceeded&&!r.definition.optional)collection.evidence.push(message);
}

async function incompleteExtraction(collection:ReportCollection,r:ReportTarget,problems:readonly string[],text:string):Promise<void>{
    const details=problems.map(e=>describe(r)+': '+e);
    // A failed workspace producer may have interrupted other modules.
    // Preserve their partial reports, but do not invent observations.
    collection.onIncomplete?.(describe(r)+': report incomplete or invalid (no observation recorded)');
    if(collection.commandSucceeded)collection.evidence.push(...details);
    await send(collection.sink,describe(r)+': '+(collection.commandSucceeded?'report extraction failed':'report incomplete or invalid (no observation recorded)')+
        '\n'+details.join('\n')+'\n'+(text.length?text+'\n':''));
}

async function recordReport(collection:ReportCollection,r:ReportTarget,fields:Readonly<Record<string,unknown>>):Promise<void>{
    const common={...r.identity,schemaVersion:1 as const,finishedAt:collection.clock.currentTime().toISOString()};
    const observation=reportObservation(fields,common);
    if(isErrors(observation)){collection.evidence.push(...observation.errors.map(e=>describe(r)+': '+e));return;}
    const {status,profile,output}=observation.value;
    if(status){
        await collection.store.appendStatus(status,r.ownerDirectory);
        collection.onStatus?.(status);
    }
    if(profile)await collection.store.appendProfile(profile,r.ownerDirectory);
    await send(collection.sink,describe(r)+': '+output);
    if(status?.succeeded===false&&collection.commandSucceeded)
        collection.evidence.push(describe(r)+': report indicates failure despite successful command');
}

async function collectReport(collection:ReportCollection,r:ReportTarget):Promise<void>{
    const info=await target(collection.access,r.directory,r.definition.file);
    if(isErrors(info)){collection.evidence.push(...info.errors);return;}
    if(info.value.kind===undefined)return missingReport(collection,r);
    if(info.value.kind!=='file'){collection.evidence.push(describe(r)+': expected ordinary file');return;}
    if(r.definition.archive)collection.archives.set(info.value.path,r);
    const query=compileReportExtract(r.definition);
    if(isErrors(query)){collection.evidence.push(...query.errors);return;}
    const text=await collection.access.readText(info.value.path);
    const extracted=query.value(text);
    if(isErrors(extracted))return incompleteExtraction(collection,r,extracted.errors,text);
    await recordReport(collection,r,extracted.value);
}

async function archiveReport(access:ReportAccess,path:string,r:ReportTarget):Promise<ErrorsOr<void>>{
    const source=await target(access,r.directory,r.definition.file);
    if(isErrors(source))return source;
    if(source.value.kind!=='file')return errors(describe(r)+': report disappeared before archival');
    const archive=await archiveTarget(access,r);
    if(isErrors(archive))return archive;
    if(archive.value.kind!==undefined)return errors('Archive already exists: '+archive.value.path);
    for(const directory of archive.value.missingParents)await access.mkdir(directory);
    await access.copy(path,archive.value.path);
    await access.remove(path,'file');
    return value(undefined);
}

export async function collectReports(access:ReportAccess,store:ObservationStore,clock:ObservationClock,reports:readonly ReportTarget[],
                                     command:ErrorsOr<ExecutionResult>,sink:OutputSink,onStatus?:(record:StatusRecord)=>void,onIncomplete?:(message:string)=>void):Promise<string[]>{
    const evidence:string[]=[];
    const archives=new Map<string,ReportTarget>();
    const commandSucceeded=!isErrors(command)&&(command.value.kind==='completed'||command.value.code===0);
    const collection:ReportCollection={access,store,clock,sink,commandSucceeded,evidence,archives,onStatus,onIncomplete};
    for(const r of reports){
        try{await collectReport(collection,r);}
        catch(e){evidence.push(...makeErrorFromException(describe(r)+': collect report',e).errors);}
    }
    // Move after *all* extractors have read the raw file. Copy exclusively
    // then unlink, so a failed copy never destroys the producer's report.
    for(const [path,r] of archives){
        try{
            const result=await archiveReport(access,path,r);
            if(isErrors(result))evidence.push(...result.errors);
        }catch(e){evidence.push(...makeErrorFromException(describe(r)+': archive report',e).errors);}
    }
    return evidence;
}
