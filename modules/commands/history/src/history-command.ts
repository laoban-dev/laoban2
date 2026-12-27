import {findWorkspaceRoot} from '@laoban/config-discovery';
import type {LocalFileAccess} from '@laoban/config-discovery';
import {compileSelection,matchesSelectionFields,normalPath} from '@laoban/module-discovery';
import type {ModuleSelection,SelectionOptions} from '@laoban/module-discovery';
import {errors,value} from '@laoban/errors';
import type {ErrorsOr} from '@laoban/errors';
import type {ExecutionContext,Output} from '@laoban/observability';
import {statusHistory,profileHistory,recentHistory,failedHistory,statusColumns,statusRows,sampleStatus,successfulProfiles,profileRows,
    validObservationSession,latestMetricSession,metricRows,metricTotals} from '@laoban/session';
import type {Observation,ObservationSource,StatusRecord,ProfileRecord,ProfileSort,HistorySeries,HistorySample,SessionLogPaths,SessionDataAccess} from '@laoban/session';
import type {ListingPresentationOptions} from '@laoban/command-support';
import {reportOutcome} from '@laoban/command-support';
import type {GitSnapshot} from '@laoban/module-discovery';
import {readSessionGit} from './session-git';
import {formatGitSnapshot} from '@laoban/module-discovery';
import type {ProjectFragment} from '@laoban/module-discovery';
import {inspectCriticalPath} from './critical-path';
import {inspectTimeline} from './timeline';
import {renderOperationProfile} from './operation-profile';
import {historyTable,formatHistoryDuration} from './history-format';
import {renderMetricTables} from './metrics-format';
import {compareQualityHistory,renderQualityComparison} from './quality-comparison';
export {historyTable,formatHistoryDuration} from './history-format';

export interface HistoryOptions extends SelectionOptions,ListingPresentationOptions {
    readonly script?:string;
    readonly invocation?:string;
    readonly session?:string;
    readonly full?:boolean;
    readonly criticalPath?:boolean;
    readonly timeline?:boolean;
    readonly operation?:string;
    readonly failed?:boolean;
    readonly last?:string;
    readonly successful?:boolean;
    readonly sort?:string;
    readonly compare?:boolean;
    readonly against?:string;
}
export type HistoryDetail='status'|'profile'|'metrics';
export interface HistoryQuery {readonly selection:ModuleSelection;readonly count:number;readonly order:ProfileSort}
export function compileHistoryQuery(detail:HistoryDetail,options:HistoryOptions):ErrorsOr<HistoryQuery>{
    if(options.operation!==undefined&&(detail!=='profile'||options.operation!=='git'||options.timeline||options.criticalPath||
        options.last!==undefined||options.sort!==undefined||options.successful||
        options.module!==undefined||options.component!==undefined||options.project!==undefined))
        return errors('--operation git supports --script, --session, --invocation, --folder, --full and --json; it cannot attribute workspace commands to individual modules');
    if(options.timeline&&(detail!=='profile'||options.criticalPath||options.last!==undefined||options.sort!==undefined||
        options.module!==undefined||options.component!==undefined||options.project!==undefined||options.folder!==undefined))
        return errors('--timeline requires complete workspace intervals; use --script, --session, --invocation, --successful or --full (not --critical-path, --last, --sort or module selectors)');
    if(options.criticalPath&&(detail!=='profile'||options.full||options.last!==undefined||options.sort!==undefined||
        options.module!==undefined||options.component!==undefined||options.project!==undefined||options.folder!==undefined))
        return errors('--critical-path requires an unfiltered module graph; use --script, --session, --invocation or --successful (not --full, --last, --sort or module selectors)');
    if(options.against!==undefined&&(!options.compare||!validObservationSession(options.against)))
        return errors('--against needs --compare and a valid earlier session identifier');
    if(options.compare&&(detail!=='metrics'||options.script!==undefined&&!['qualityCheck','releasePreflight'].includes(options.script)||
        options.module!==undefined||options.component!==undefined||options.project!==undefined||options.folder!==undefined||options.invocation!==undefined))
        return errors('--compare requires whole-workspace quality history; use --script qualityCheck or releasePreflight and optionally --session / --against');
    const selection=compileSelection(options);
    if('errors' in selection)return selection;
    if(options.session!==undefined&&!validObservationSession(options.session))return errors('Invalid session identifier');
    const count=detail==='profile'&&options.last!==undefined?Number(options.last):10;
    if(detail==='profile'&&options.last!==undefined&&(!/^\d+$/.test(options.last)||!Number.isSafeInteger(count)||count<=0))
        return errors('Expected a positive integer for --last');
    const order=detail==='profile'?(options.sort??'directory'):'directory';
    if(order!=='directory'&&order!=='last'&&order!=='mean'&&order!=='min'&&order!=='max')
        return errors('Expected directory, last, mean, min or max for --sort');
    return value({selection:selection.value,count,order});
}
/** Select against recorded facts only. Folder is actual working directory;
 * ownership is authored attribution, never inferred from folder. */
export function selectObservations<T extends Observation>(options:HistoryOptions,selection:ModuleSelection,records:readonly T[]):ErrorsOr<readonly T[]>{
    const ownershipActive=selection.module!==undefined||selection.component!==undefined||selection.project!==undefined;
    const candidates=records.filter(r=>(selection.folder?.test(r.directory)??true)&&
        (options.script===undefined||options.script===r.script)&&
        (options.invocation===undefined||options.invocation===r.invocation)&&
        (options.session===undefined||options.session===r.session));
    const unknown=ownershipActive?candidates.filter(r=>r.attribution===undefined).length:0;
    const selected=candidates.filter(r=>r.attribution===undefined?!ownershipActive:
        matchesSelectionFields(selection,r.attribution.module,r.attribution.component,r.attribution.project,r.directory));
    return {...value(selected),...(unknown?{warnings:[unknown+' historical observation(s) have no recorded ownership; excluded by module/component/project selectors']}: {})};
}
const json=(document:unknown)=>JSON.stringify(document)+'\n';
const utc=(time:string)=>time.slice(0,19).replace('T',' ');
const recordsOf=<T>(series:HistorySeries<T>)=>series.flatMap(e=>e.samples.flatMap(s=>s.records));
const identityColumns=(r:Observation)=>[r.directory,r.script,String(r.step)];
const latestOf=<T>(samples:readonly [HistorySample<T>,...HistorySample<T>[]])=>samples[samples.length-1]!;
const sampleSucceeded=(s:HistorySample<StatusRecord>)=>sampleStatus(s)!=='failed';
function statusDetail(r:StatusRecord,logPaths:SessionLogPaths):readonly string[]{
    // Only derive a log location when the authored owner is known. Imported
    // records may refer to a different storage adapter/layout.
    const log=r.logPath===undefined&&r.attribution===undefined?'':'.laoban/sessions/'+r.session+'/'+
        (r.logPath??logPaths.legacyInstanceLogPath(r.reportSource?.instance??r.instance,r.reportSource?r.reportSource.module:r.attribution!.module,r.reportSource?.project??r.attribution!.project));
    return [...identityColumns(r),String(r.succeeded),r.exitCode===null?'':String(r.exitCode),utc(r.finishedAt),r.session,r.instance,
        r.errors.join('; '),r.warnings.join('; '),log];
}
export function renderStatus(root:string,options:HistoryOptions,series:HistorySeries<StatusRecord>,logPaths:SessionLogPaths):string{
    const latest=recentHistory(1,series),columns=statusColumns(latest),selected=options.failed?failedHistory(latest):latest;
    if(options.full){
        const records=recordsOf(selected);
        return options.json?json({root,records}):historyTable([
            ['DIRECTORY','SCRIPT','STEP','STATUS','EXIT','FINISHED (UTC)','SESSION','INSTANCE','ERRORS','WARNINGS','LOG'],
            ...records.map(r=>statusDetail(r,logPaths))
        ]);
    }
    const rows=statusRows(columns,selected);
    return options.json?json({root,columns,rows:rows.map(({directory,cells})=>({directory,cells:cells.map(cell=>{
        if(cell===null)return null;
        const sample=latestOf(cell);
        return {session:sample.session,finishedAt:sample.finishedAt,status:sampleSucceeded(sample),attempts:sample.records.length};
    })}))}):historyTable([['DIRECTORY',...columns],...rows.map(({directory,cells})=>[directory,...cells.map(cell=>cell===null?'':String(sampleSucceeded(latestOf(cell))))])]);
}
const jsonNs=(ns:bigint):number|string=>ns<=BigInt(Number.MAX_SAFE_INTEGER)?Number(ns):String(ns);
export function renderProfile(root:string,options:HistoryOptions,order:ProfileSort,series:HistorySeries<ProfileRecord>):string{
    const rows=profileRows(order,series);
    if(options.full){
        const indexed=new Map(series.map(e=>[e.key,e.samples]));
        const records=rows.flatMap(row=>indexed.get(row.key)!.flatMap(s=>s.records));
        return options.json?json({root,records}):historyTable([
            ['DIRECTORY','SCRIPT','STEP','DURATION','FINISHED (UTC)','SESSION','INSTANCE'],
            ...records.map(r=>[...identityColumns(r),formatHistoryDuration(BigInt(r.durationNs)),utc(r.finishedAt),r.session,r.instance])
        ]);
    }
    return options.json?json({root,rows:rows.map(({key,summary:s})=>({...key,lastNs:jsonNs(s.lastNs),
        meanNs:Number(s.meanNs.numerator)/Number(s.meanNs.denominator),minNs:jsonNs(s.minNs),maxNs:jsonNs(s.maxNs),samples:s.samples}))}):
        historyTable([['DIRECTORY','SCRIPT','STEP','LAST','MEAN','MIN','MAX','N'],...rows.map(({key,summary:s})=>[
            key.directory,key.script,String(key.step??''),formatHistoryDuration(s.lastNs),formatHistoryDuration(s.meanNs),formatHistoryDuration(s.minNs),formatHistoryDuration(s.maxNs),String(s.samples)
        ])],column=>column>=2);
}

/** A readable projection of the same generic numeric event fields.
 * The totals are cumulative report time, not wall-clock execution time. */
export function renderMetrics(root:string,options:HistoryOptions,session:string|undefined,statuses:readonly StatusRecord[],profiles:readonly ProfileRecord[],git?:GitSnapshot):string{
    const rows=session===undefined?[]:metricRows(session,statuses,profiles),totals=metricTotals(rows);
    const serialize=<T extends {durationNs:bigint|null}>(r:T)=>({...r,durationNs:r.durationNs===null?null:jsonNs(r.durationNs)});
    if(options.json)return json({root,session:session??null,...(git?{git}:{}),rows:rows.map(serialize),totals:totals.map(serialize)});
    const gitLine=git?formatGitSnapshot(git)+'\n':session?'Git: not recorded\n':'';
    if(!rows.length)return gitLine+'No recorded metrics or execution timings'+(session?' for session '+session:'')+'\n';
    const title='Session: '+session+'\n'+gitLine;
    return title+renderMetricTables(rows,totals)+'\n'+title;
}

/** Read-only boundary: nearest .laoban marker; only critical-path mode loads the current graph. */
export async function inspectHistory(context:ExecutionContext,errorOutput:Output,files:LocalFileAccess,sessionData:SessionDataAccess,logPaths:SessionLogPaths,
                                     sourceFor:(root:string)=>ObservationSource,cwd:()=>string,detail:HistoryDetail,options:HistoryOptions,currentSession?:string,currentSessionRoot?:string,loadProject?:(root:string)=>Promise<ErrorsOr<ProjectFragment>>):Promise<void>{
    const current=options.session==='current';
    if(current){
        if(!currentSession)reportOutcome(errors('--session current requires an enclosing Laoban execution'),errorOutput);
        options={...options,session:currentSession!};
    }
    const report=<T>(result:ErrorsOr<T>)=>reportOutcome(result,errorOutput);
    const {selection,count,order}=report(compileHistoryQuery(detail,options));
    const root=report(await findWorkspaceRoot(files,options.directory??cwd()));
    if(current&&currentSessionRoot){
        const canonical=await files.canonicalPath(root);
        if(files.pathIdentity(canonical)!==files.pathIdentity(currentSessionRoot))
            report(errors('--session current belongs to another workspace'));
    }
    const source=sourceFor(files.paths.join(root,'.laoban'));
    if(options.compare){
        // Keep both sessions in the selection; --session identifies the current
        // sample rather than filtering out all possible baselines.
        const script=options.script??'qualityCheck';
        const statuses=report(await source.readStatus()).filter(r=>r.script===script);
        const comparison=report(await compareQualityHistory(files,root,statuses,options.session,options.against));
        context.output(renderQualityComparison(normalPath(files.paths,root),comparison,options.json===true));
        return;
    }
    const selected=<T extends Observation>(result:ErrorsOr<readonly T[]>)=>report(selectObservations(options,selection,report(result)));
    if(options.operation){
        context.output(renderOperationProfile(normalPath(files.paths,root),selected(await source.readProfile()),options.session,options.json===true,options.full===true));
    }else if(options.timeline){
        context.output(report(inspectTimeline(normalPath(files.paths,root),options,selected(await source.readProfile()),selected(await source.readStatus()))));
    }else if(options.criticalPath){
        if(!loadProject)throw Error('Critical path requires a project graph source');
        const profiles=selected(await source.readProfile()),statuses=selected(await source.readStatus());
        context.output(report(await inspectCriticalPath(files.paths,normalPath(files.paths,root),options,profiles,statuses,()=>loadProject(root))));
    }else if(detail==='status'){
        context.output(renderStatus(normalPath(files.paths,root),options,statusHistory(selected(await source.readStatus())),logPaths));
    }else if(detail==='metrics'){
        const statuses=selected(await source.readStatus());
        const session=options.session??latestMetricSession(statuses);
        const profiles=selected(await source.readProfile());
        const text=renderMetrics(normalPath(files.paths,root),options,session,statuses,profiles,session?await readSessionGit(sessionData,root,session):undefined);
        context.output(text);
    }else{
        const profiles=profileHistory(selected(await source.readProfile()));
        const eligible=options.successful?successfulProfiles(statusHistory(selected(await source.readStatus())),profiles):profiles;
        context.output(renderProfile(normalPath(files.paths,root),options,order,recentHistory(count,eligible)));
    }
}
