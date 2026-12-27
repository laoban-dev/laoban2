import {errors,value,flatMapErrorsOr,mapErrorsOr,flattenArrayOfErrorsOr} from '@laoban/errors';
import type {ErrorsOr} from '@laoban/errors';
import type {ExecutionRequest} from '@laoban/execution';
import type {PathOperations} from '@laoban/config-discovery';
import {mergeVariables} from '@laoban/module-discovery';
import type {Step,Scope} from '@laoban/script-config';
import type {TemplateFunction} from '@laoban/template';
import {eligibility,resolveRequest,resolveReport} from './preparation';
import type {Candidate,CallSite,SkipReason,PlannedReport} from './plan';
import type {InvocationIntent} from './intent';
import type {CompositionOptions,Group,Chunk,ConcreteAction,WorkspacePartitionDecision} from './composition-model';
import {contextual,leaf,combineChunks,partitionGroup} from './composition-model';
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
    const partitionable=(step:Step)=>step.policy.commandPartition||step.policy.profilePartition;
    const effectiveOrder=(step:Step,scope:Scope)=>scope==='module'||partitionable(step)?intent.linksOrder??step.policy.linksOrder:step.policy.linksOrder;
    const candidate=(group:Group,path:readonly CallSite[],step:Step,scope:Scope,module:string|null,action:Candidate['action']):Candidate=>({
        id:JSON.stringify([rootScript,path,step.id,group.id,module]),group:group.id,rootScript,path,step:step.id,
        ...(step.name!==null?{stepName:step.name}:{}),
        ...(step.policy.profilePartition?{profilePartition:true}:{}),
        ...(scope==='workspace'&&partitionable(step)&&action.kind==='ready'?{workspacePartition:true}:{}),
        ...(scope==='workspace'&&step.policy.nativeLinksOrder&&intent.linksOrder===undefined?{exactLinksSelection:true}:{}),
        target:{scope,module},members:group.members.map(m=>m.name),singleton:step.policy.singleton===true,linksOrder:action.kind==='skipped'&&action.reference?step.policy.linksOrder:scope==='workspace'&&partitionable(step)&&action.kind==='skipped'?false:effectiveOrder(step,scope),action
    });
    const skipped=(group:Group,path:readonly CallSite[],step:Step,scope:Scope,module:string|null,reason:SkipReason,reference:boolean)=>
        leaf(candidate(group,path,step,scope,module,{kind:'skipped',reason,reference}));
    type Prepared={kind:'skipped';reason:SkipReason}|{kind:'ready';request:ExecutionRequest};
    function prepare(group:Group,member:Group['members'][number],step:Step,action:ConcreteAction):ErrorsOr<Prepared>{
        const scope=action.scope,dict=dictionary(group,member,scope);
        return flatMapErrorsOr(eligibility(options.platform,dict,step.policy,functions),(reason):ErrorsOr<Prepared>=>{
            if(reason!==undefined)return value({kind:'skipped',reason});
            if(step.policy.make&&scope==='workspace')return errors('make requires module scope');
            if(step.policy.make&&intent.mode!=='build'){
                if(!options.impactedModules)return errors('make requires impact knowledge');
                if(!options.impactedModules.has(member.name))return value({kind:'skipped',reason:'unaffected'});
            }
            if(effectiveOrder(step,scope)&&scope==='workspace'&&!partitionable(step))return errors('linksOrder requires module scope or a partitionable workspace command');
            return mapErrorsOr(resolveRequest(options.paths,dict,scope==='workspace'?member.projectDirectory:member.directory,step.policy,action.command,functions),request=>({kind:'ready',request}));
        });
    }
    const preview=(group:Group,step:Step,action:ConcreteAction):ErrorsOr<ExecutionRequest|undefined>=>
        mapErrorsOr(prepare(group,group.members[0]!,step,action),p=>p.kind==='ready'?p.request:undefined);
    function materialise(group:Group,path:readonly CallSite[],step:Step,action:ConcreteAction):ErrorsOr<Chunk>{
        const scope=action.scope,targets=scope==='workspace'?[group.members[0]!]:group.members;
        return mapErrorsOr(flattenArrayOfErrorsOr(targets.map(member=>{
            const module=scope==='module'?member.name:null,label=group.name+' step '+step.id+' ('+(module??'workspace')+')';
            return contextual(label,flatMapErrorsOr(prepare(group,member,step,action),prepared=>{
                if(prepared.kind==='skipped')return value(skipped(group,path,step,scope,module,prepared.reason,false));
                const request=prepared.request;
                const capacity=step.policy.commandPartition
                    ?options.commandCapacity?.(action.executor,request)??errors('Command capacity port is unavailable')
                    :value(true);
                return flatMapErrorsOr(capacity,fits=>{
                    if(!fits)return errors('Rendered command exceeds executor capacity');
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
                            stopOnError:step.policy.stopOnError,status:step.policy.status,...(step.policy.quiet?{quiet:true}:{}),
                            ...(step.result?.length?{results:step.result,validationMembers:validation.map(m=>m.name),reports}:scope==='workspace'&&effectiveOrder(step,scope)?{validationMembers:validation.map(m=>m.name)}:{})}))));
                });
            }));
        })),combineChunks);
    }
    function materialisePartitions(group:Group,path:readonly CallSite[],step:Step,action:ConcreteAction,partitions:WorkspacePartitionDecision):ErrorsOr<Chunk>{
        if(partitions.kind==='unchanged')return materialise(group,path,step,action);
        return flatMapErrorsOr(flattenArrayOfErrorsOr(partitions.groups.map(members=>
            materialise({...partitionGroup(group,partitions,members),id:nextId()},path,step,action))),chunks=>{
            const combined=combineChunks(chunks);
            const reports=combined.candidates.flatMap(c=>c.action.kind==='ready'?c.action.reports??[]:[]);
            return mapErrorsOr(validateReportPaths(options.paths,options.workspaceRoot??group.members[0]!.projectDirectory,reports),()=>combined);
        });
    }
    return {skipped,preview,effectiveOrder,materialisePartitions};
}
