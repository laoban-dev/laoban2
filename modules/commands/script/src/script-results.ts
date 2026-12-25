import {errors,value,isErrors,makeErrorFromException} from '@laoban/errors';
import type {ErrorsOr} from '@laoban/errors';
import {compileReportExtract} from '@laoban/script-config';
import {target} from '@laoban/execution';
import type {ExecutionResult,OutputSink} from '@laoban/execution';
import type {ResultDefinition} from '@laoban/script-config';
import type {ObservationIdentity,ObservationStore,ObservationClock,StatusRecord} from '@laoban/session';
import type {FileAccess} from '@laoban/execution';
import type {ReadTextFile} from '@laoban/filesystem';
export type ReportAccess=FileAccess & {readonly readText:ReadTextFile};

export interface ReportTarget {
    readonly definition:Extract<ResultDefinition,{file:string}>;
    readonly directory:string;
    readonly archiveRoot?:string;
    readonly ownerDirectory?:string;
    readonly identity:ObservationIdentity;
}
const object=(v:unknown):v is Record<string,unknown>=>typeof v==='object'&&v!==null&&!Array.isArray(v);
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
export async function collectReports(access:ReportAccess,store:ObservationStore,clock:ObservationClock,reports:readonly ReportTarget[],
                                     command:ErrorsOr<ExecutionResult>,sink:OutputSink,onStatus?:(record:StatusRecord)=>void,onIncomplete?:(message:string)=>void):Promise<string[]>{
    const evidence:string[]=[];
    const archives=new Map<string,ReportTarget>();
    const commandSucceeded=!isErrors(command)&&(command.value.kind==='completed'||command.value.code===0);
    for(const r of reports){
        try{
            const info=await target(access,r.directory,r.definition.file);
            if(isErrors(info)){evidence.push(...info.errors);continue;}
            if(info.value.kind===undefined){
                const message=describe(r)+': report missing (no observation recorded)';
                if(!commandSucceeded||!r.definition.optional)onIncomplete?.(message);
                await send(sink,message+'\n');
                if(commandSucceeded&&!r.definition.optional)evidence.push(message);
                continue;
            }
            if(info.value.kind!=='file'){evidence.push(describe(r)+': expected ordinary file');continue;}
            if(r.definition.archive)archives.set(info.value.path,r);
            const query=compileReportExtract(r.definition);
            if(isErrors(query)){evidence.push(...query.errors);continue;}
            const text=await access.readText(info.value.path);
            const extracted=query.value(text);
            if(isErrors(extracted)){
                const details=extracted.errors.map(e=>describe(r)+': '+e);
                // A failed workspace producer may have interrupted other modules.
                // Preserve their partial reports, but do not invent observations.
                onIncomplete?.(describe(r)+': report incomplete or invalid (no observation recorded)');
                if(commandSucceeded)evidence.push(...details);
                await send(sink,describe(r)+': '+(commandSucceeded?'report extraction failed':'report incomplete or invalid (no observation recorded)')+
                    '\n'+details.join('\n')+'\n'+(text.length?text+'\n':''));
                continue;
            }
            const {status,errors:problems,profile,metrics,warnings}=extracted.value;
            const common={...r.identity,schemaVersion:1 as const,finishedAt:clock.currentTime().toISOString()};
            const validTexts=(x:unknown):x is string[]=>Array.isArray(x)&&x.every(v=>typeof v==='string');
            const duration=object(profile)&&typeof profile.durationMs==='number'?Math.round(profile.durationMs*1e6):undefined;
            if(status!==undefined&&typeof status!=='boolean'||problems!==undefined&&!validTexts(problems)||warnings!==undefined&&!validTexts(warnings)||
                status===true&&Array.isArray(problems)&&problems.length>0||profile!==undefined&&(duration===undefined||duration<0||!Number.isSafeInteger(duration))||
                metrics!==undefined&&(!object(metrics)||!Object.values(metrics).every(v=>typeof v==='number'&&Number.isFinite(v)))||
                status===undefined&&(metrics!==undefined||problems!==undefined||warnings!==undefined)){
                evidence.push(describe(r)+': invalid result observation fields');continue;
            }
            if(status!==undefined){
                const record:StatusRecord={...common,succeeded:status as boolean,exitCode:null,
                errors:(problems??[]) as string[],warnings:(warnings??[]) as string[],...(metrics===undefined?{}:{metrics:metrics as Record<string,number>})};
                await store.appendStatus(record,r.ownerDirectory);
                onStatus?.(record);
            }
            if(duration!==undefined)await store.appendProfile({...common,durationNs:duration},r.ownerDirectory);
            await send(sink,describe(r)+': '+(status===undefined?'':status?'passed ':'failed ')+(duration===undefined?'':(duration/1e6)+'ms ')+
                (metrics===undefined?'':JSON.stringify(metrics))+'\n'+(Array.isArray(problems)&&problems.length?problems.join('\n')+'\n':''));
            if(status===false&&commandSucceeded)evidence.push(describe(r)+': report indicates failure despite successful command');
        }catch(e){evidence.push(...makeErrorFromException(describe(r)+': collect report',e).errors);}
    }
    // Move after *all* extractors have read the raw file. Copy exclusively
    // then unlink, so a failed copy never destroys the producer's report.
    for(const [path,r] of archives){
        try{
            const source=await target(access,r.directory,r.definition.file);
            if(isErrors(source)){evidence.push(...source.errors);continue;}
            if(source.value.kind!=='file'){evidence.push(describe(r)+': report disappeared before archival');continue;}
            const archive=await archiveTarget(access,r);
            if(isErrors(archive)){evidence.push(...archive.errors);continue;}
            if(archive.value.kind!==undefined){evidence.push('Archive already exists: '+archive.value.path);continue;}
            for(const directory of archive.value.missingParents)await access.mkdir(directory);
            await access.copy(path,archive.value.path);
            await access.remove(path,'file');
        }catch(e){evidence.push(...makeErrorFromException(describe(r)+': archive report',e).errors);}
    }
    return evidence;
}
