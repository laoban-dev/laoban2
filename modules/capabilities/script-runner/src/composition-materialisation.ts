import {errors,value,flatMapErrorsOr,mapErrorsOr,flattenArrayOfErrorsOr} from '@laoban/errors';
import type {ErrorsOr} from '@laoban/errors';
import type {PathOperations} from '@laoban/config-discovery';
import {mergeVariables} from '@laoban/module-discovery';
import type {Step,Scope} from '@laoban/script-config';
import type {TemplateFunction} from '@laoban/template';
import {eligibility,resolveRequest,resolveReport} from './preparation';
import type {Candidate,CallSite,SkipReason,PlannedReport} from './plan';
import type {InvocationIntent} from './intent';
import type {CompositionOptions,Group,Chunk,ConcreteAction,WorkspacePartitionDecision} from './composition-model';
import {contextual,leaf,combineChunks} from './composition-model';
import {validationMembers} from './composition-selection';
import type {GroupDictionary} from './composition-selection';

/** A single producer may have several extractors for one raw file. It may
 * only archive that file once, and distinct reports cannot share a destination. */
export function validateReportPaths(paths:PathOperations,root:string,reports:readonly PlannedReport[]):ErrorsOr<void>{
    const source=(r:PlannedReport)=>paths.resolve(r.directory,r.definition.file).split(paths.sep).join('/').toLowerCase();
    const destinations=new Map<string,string>(),sources=new Map<string,string>();
    const overlap=(a:string,b:string)=>a===b||a.startsWith(b+'/')||b.startsWith(a+'/');
    for(const r of reports){
        if(!r.definition.archive)continue;
        const from=source(r),to=paths.resolve(root,r.definition.archive).split(paths.sep).join('/').toLowerCase();
        if(reports.some(other=>overlap(source(other),to)))return errors('Report archive overlaps a producer file: '+r.definition.archive);
        if(sources.has(from)&&sources.get(from)!==to)return errors('One report file cannot have two archives: '+r.definition.file);
        if([...destinations].some(([path,owner])=>overlap(path,to)&&(path!==to||owner!==from)))
            return errors('Conflicting report archives: '+r.definition.archive);
        sources.set(from,to);destinations.set(to,from);
    }
    return value(undefined);
}
/** All strategies share candidate identity, rendering, reports and dependency
 * frontiers. Only actual splits allocate additional group identities. */
export function createStepMaterialiser(rootScript:string,options:CompositionOptions,intent:InvocationIntent,functions:ReadonlyMap<string,TemplateFunction>,dictionary:GroupDictionary,nextId:()=>number){
    const candidate=(group:Group,path:readonly CallSite[],step:Step,scope:Scope,module:string|null,action:Candidate['action']):Candidate=>({
        id:JSON.stringify([rootScript,path,step.id,group.id,module]),group:group.id,rootScript,path,step:step.id,
        ...(step.policy.profilePartition?{profilePartition:true}:{}),
        target:{scope,module},members:group.members.map(m=>m.name),singleton:step.policy.singleton===true,linksOrder:scope==='module'&&!(action.kind==='skipped'&&action.reference)?intent.linksOrder??step.policy.linksOrder:step.policy.linksOrder,action
    });
    const skipped=(group:Group,path:readonly CallSite[],step:Step,scope:Scope,module:string|null,reason:SkipReason,reference:boolean)=>
        leaf(candidate(group,path,step,scope,module,{kind:'skipped',reason,reference}));
    function materialise(group:Group,path:readonly CallSite[],step:Step,action:ConcreteAction):ErrorsOr<Chunk>{
        const scope=action.scope,targets=scope==='workspace'?[group.members[0]!]:group.members;
        return mapErrorsOr(flattenArrayOfErrorsOr(targets.map(member=>{
            const module=scope==='module'?member.name:null,dict=dictionary(group,member,scope),label=group.name+' step '+step.id+' ('+(module??'workspace')+')';
            return contextual(label,flatMapErrorsOr(eligibility(options.platform,dict,step.policy,functions),reason=>{
                if(reason!==undefined)return value(skipped(group,path,step,scope,module,reason,false));
                if(step.policy.make&&scope==='workspace')return errors('make requires module scope');
                if(step.policy.make&&intent.mode!=='build'){
                    if(!options.impactedModules)return errors('make requires impact knowledge');
                    if(!options.impactedModules.has(member.name))return value(skipped(group,path,step,scope,module,'unaffected',false));
                }
                if(step.policy.linksOrder&&scope==='workspace')return errors('linksOrder requires module scope');
                return flatMapErrorsOr(resolveRequest(options.paths,dict,scope==='workspace'?member.projectDirectory:member.directory,step.policy,action.command,functions),request=>{
                    const validation=validationMembers(group,options,intent);
                    const reports=flattenArrayOfErrorsOr((step.result??[]).flatMap((definition,index)=>{
                        if(!('file' in definition))return [];
                        return (definition.scope==='modules'?validation:[member]).map(target=>{
                            const reportScope=definition.scope==='workspace'?'workspace':'module';
                            const workspaceRoot=options.workspaceRoot??target.projectDirectory;
                            const directory=definition.scope==='modules'?target.directory:request.directory;
                            const variables=mergeVariables(dictionary(group,target,reportScope),{
                                ...(reportScope==='module'?{workspaceModuleOffset:options.paths.relative(workspaceRoot,target.directory).split(options.paths.sep).join('/')||'.'}:{}),
                                workspaceProjectOffset:options.paths.relative(workspaceRoot,target.projectDirectory).split(options.paths.sep).join('/')||'.'
                            });
                            return contextual('result '+(index+1)+' ('+(reportScope==='module'?target.name:'workspace')+')',
                                mapErrorsOr(resolveReport(variables,definition,functions),definition=>({
                                    definition,index,directory,module:reportScope==='module'?target.name:null
                                } satisfies PlannedReport)));
                        });
                    }));
                    return flatMapErrorsOr(reports,reports=>mapErrorsOr(validateReportPaths(options.paths,options.workspaceRoot??member.projectDirectory,reports),()=>
                        leaf(candidate(group,path,step,scope,module,{kind:'ready',executor:action.executor,...request,
                            stopOnError:step.policy.stopOnError,status:step.policy.status,
                            ...(step.result?.length?{results:step.result,validationMembers:validation.map(m=>m.name),reports}:{})}))));
                });
            }));
        })),combineChunks);
    }
    function materialisePartitions(group:Group,path:readonly CallSite[],step:Step,action:ConcreteAction,partitions:WorkspacePartitionDecision):ErrorsOr<Chunk>{
        if(partitions.kind==='unchanged')return materialise(group,path,step,action);
        return flatMapErrorsOr(flattenArrayOfErrorsOr(partitions.groups.map(members=>
            materialise({...group,id:nextId(),members},path,step,action))),chunks=>{
            const combined=combineChunks(chunks);
            const reports=combined.candidates.flatMap(c=>c.action.kind==='ready'?c.action.reports??[]:[]);
            return mapErrorsOr(validateReportPaths(options.paths,options.workspaceRoot??group.members[0]!.projectDirectory,reports),()=>combined);
        });
    }
    return {skipped,materialisePartitions};
}
