import {workspaceModuleGraph,normalPath} from '@laoban/module-discovery';
import type {ProjectFragment} from '@laoban/module-discovery';
import {weightedCriticalPath} from '@laoban/topological-sort';
import {sameIdentity,elapsedProfiles,workspaceStepKey} from '@laoban/session';
import type {ElapsedProfile,ProfileRecord,StatusRecord} from '@laoban/session';
import {errors,value,isErrors} from '@laoban/errors';
import type {ErrorsOr} from '@laoban/errors';
import {formatHistoryDuration,historyTable} from './history-format';
import type {HistoryOptions} from './history-command';

const compare=(a:string,b:string)=>a<b?-1:a>b?1:0;
const serial=(n:bigint)=>n<=BigInt(Number.MAX_SAFE_INTEGER)?Number(n):String(n);
const id=(r:ProfileRecord|StatusRecord)=>JSON.stringify([r.session,r.instance]);

/** One logical workspace step, not the latest duration of each module independently.
 * Current authored graph is the model; it does not claim to reconstruct past scheduling.
 * Missing module durations contribute zero ONLY to a labelled known-time bound. */
export async function inspectCriticalPath(root:string,options:HistoryOptions,profiles:readonly ProfileRecord[],statuses:readonly StatusRecord[],
        loadProject:()=>Promise<ErrorsOr<ProjectFragment>>):Promise<ErrorsOr<string>>{
    const script=options.script??'compile';
    const statusById=new Map(statuses.map(r=>[id(r),r]));
    const statusFor=(r:ProfileRecord)=>{
        const status=statusById.get(id(r));
        return status&&sameIdentity(status,r)?status.succeeded:null;
    };
    const workspaceStatus=(timing:ElapsedProfile):boolean|null=>{
        const batch=workspaceStepKey(timing.records[0]);
        const matched=timing.records.map(statusFor);
        const related=batch===undefined?[]:statuses.filter(r=>workspaceStepKey(r)===batch);
        if(matched.includes(false)||related.some(r=>!r.succeeded))return false;
        if(matched.includes(null)||batch!==undefined&&related.length!==timing.records.length)return null;
        return true;
    };
    const timing=elapsedProfiles(profiles.filter(r=>r.script===script&&r.directory==='.'&&r.attribution?.module===null&&!r.reportSource&&
        (options.session===undefined||r.session===options.session)&&(options.invocation===undefined||r.invocation===options.invocation)))
        .filter(t=>!options.successful||workspaceStatus(t)===true).at(-1);
    if(!timing)return errors('No recorded workspace execution timing for '+JSON.stringify(script)+(options.session?' in session '+options.session:''));
    const workspace=timing.records.at(-1)!;
    const producers=new Set(timing.records.map(r=>r.instance));
    const succeeded=workspaceStatus(timing);
    const project=await loadProject();
    if(isErrors(project))return project;
    if(project.value.definition.identity.name!==workspace.attribution!.project)
        return errors('Recorded workspace project does not match the current project');
    const graph=workspaceModuleGraph(project.value);
    if(isErrors(graph))return graph;
    const reports=new Map<string,ProfileRecord[]>();
    const unmatched=new Set<string>();
    for(const r of profiles){
        // Only reports derived from the producers of this exact workspace step.
        // Old/other sessions, direct module runs and unrelated attempts cannot fill gaps.
        if(r.session!==workspace.session||r.script!==workspace.script||r.invocation!==workspace.invocation||
            r.invocationId!==workspace.invocationId||r.step!==workspace.step||
            !r.reportSource||!producers.has(r.reportSource.instance)||r.reportSource.project!==workspace.attribution!.project||
            r.reportSource.module!==null||r.attribution?.project!==workspace.attribution!.project||r.attribution.module===null)continue;
        const name=r.attribution.module;
        if(!graph.value.nodes.has(name)||normalPath(graph.value.nodes.get(name)!.module.directory)!==normalPath(r.directory)){
            unmatched.add(name);continue;
        }
        const existing=reports.get(name)??[];
        existing.push(r);reports.set(name,existing);
    }
    const weights=new Map<string,bigint>();
    const missing:{module:string;directory:string;reason:string}[]=[];
    let total=0n,measured=0;
    for(const [name,owned] of graph.value.nodes){
        const records=reports.get(name)??[];
        const reason=records.length===0?'no matching timing':records.length>1?'multiple matching timings':
            statusFor(records[0]!)===true?undefined:'failed or unverified report';
        if(reason!==undefined)missing.push({module:name,directory:owned.module.directory,reason});
        const weight=reason===undefined?BigInt(records[0]!.durationNs):0n;
        weights.set(name,weight);total+=weight;if(reason===undefined)measured++;
    }
    const path=weightedCriticalPath(graph.value,weights);
    if(isErrors(path))return path;
    const complete=missing.length===0&&unmatched.size===0&&succeeded===true&&measured>0;
    const missingNames=new Set(missing.map(r=>r.module));
    const rows=path.value.path.map(name=>({module:name,directory:graph.value.nodes.get(name)!.module.directory,
        durationNs:missingNames.has(name)?null:serial(weights.get(name)!)}));
    const workspaceNs=timing.durationNs;
    const document={root,script,session:workspace.session,instance:workspace.instance,model:'current authored module dependency graph',
        complete,workspaceSucceeded:succeeded,...(producers.size>1?{instances:[...producers]}:{}),workspaceDurationNs:serial(workspaceNs),knownCriticalPathNs:serial(path.value.duration),
        knownModuleTimeNs:serial(total),measuredModules:measured,totalModules:graph.value.nodes.size,path:rows,missingModules:missing,
        unmatchedModules:[...unmatched].sort(compare)};
    if(options.json)return value(JSON.stringify(document)+'\n');
    const clean=(s:string)=>s.replace(/[\u0000-\u001f\u007f-\u009f]/g,' ');
    const title='Critical path: '+clean(script)+' (session '+clean(workspace.session)+')\n';
    const header='Model: current authored module dependencies; estimate, not actual scheduler trace\n'+
        'Workspace execution: '+formatHistoryDuration(workspaceNs)+(succeeded!==true?' (failed or unverified)':'')+'\n'+
        'Measured module time: '+formatHistoryDuration(total)+' ('+measured+'/'+graph.value.nodes.size+' modules)\n'+
        (complete?'Estimated critical path: ':'Known critical path lower bound (incomplete): ')+formatHistoryDuration(path.value.duration)+'\n';
    const details=historyTable([['MODULE','DIRECTORY','TIME'],...rows.map(r=>[r.module,r.directory,r.durationNs===null?'unknown':formatHistoryDuration(weights.get(r.module)!)])],i=>i===2);
    const omitted=missing.length?'\nMissing usable timings:\n'+historyTable([['MODULE','DIRECTORY','REASON'],...missing.map(r=>[r.module,r.directory,r.reason])]):'';
    const extra=unmatched.size?'\nHistorical reports not matching current modules/directories: '+[...unmatched].sort(compare).map(clean).join(', ')+'\n':'';
    return value(title+header+details+omitted+extra);
}
