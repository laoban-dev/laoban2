import {errors,value,flatMapErrorsOr,mapErrorsOr,flattenArrayOfErrorsOr,isErrors} from '@laoban/errors';
import type {PathOperations} from '@laoban/config-discovery';
import type {ErrorsOr} from '@laoban/errors';
import {mergeContributions} from '@laoban/config-discovery';
import type {DocumentObject} from '@laoban/config-discovery';
import {contextProgramVariables,moduleDirectoryAbsolute,mergeVariables} from '@laoban/module-discovery';
import type {ModuleContext} from '@laoban/module-discovery';
import {resolveScript} from '@laoban/script-config';
import type {ScriptFragments,Script,Step,ExecutorSyntax,Scope} from '@laoban/script-config';
import {compileValueTemplate,defaultFunctions} from '@laoban/template';
import type {TemplateFunction} from '@laoban/template';
import {eligibility,renderRequired,resolveRequest,resolveReport} from './preparation';
import {edge} from './plan';
import {partitionByProfile,profileDurationKey} from './profile-partition';
import {defaultInvocationIntent} from './intent';
import type {InvocationIntent} from './intent';
import type {Candidate,CandidateEdge,CallSite,Expansion,SkipReason,PlannedReport} from './plan';

export interface ScriptMember {
    readonly name:string; readonly projectDirectory:string; readonly directory:string;
    readonly variables:DocumentObject; readonly programVariables:DocumentObject;
    readonly contributionNames:readonly string[]; readonly scripts:ScriptFragments; readonly syntax:ExecutorSyntax;
}
export type ScriptRequest={readonly name:string}|{readonly command:string};
export function withArguments(args:readonly string[],variables:DocumentObject):DocumentObject {
    return {...Object.fromEntries(Object.entries(variables).filter(([key])=>!/^args\d+$/.test(key))),
        args:[...args],...Object.fromEntries(args.map((arg,i)=>['args'+i,arg]))};
}
export function scriptMemberFromContext(context:ModuleContext,request:ScriptRequest,args:readonly string[]):ScriptMember{
    const scripts=mergeContributions(context.contributions);
    return {name:context.module.name,projectDirectory:context.project.directory,directory:moduleDirectoryAbsolute(context.project,context.module),
        variables:withArguments(args,context.variables),programVariables:withArguments(args,contextProgramVariables(context)),
        contributionNames:context.contributions.filter(c=>c.included).map(c=>c.name),syntax:context.executorSyntax,
        scripts:'name' in request?scripts:{...scripts,run:{description:'Ad-hoc command',defaults:{},steps:[{command:request.command,options:{}}]}}};
}
export interface CompositionOptions {readonly paths:PathOperations;readonly platform:string;readonly sameScriptData:(a:unknown,b:unknown)=>boolean;readonly runtime?:{readonly localWorkers:number;readonly pnpmWorkspaceConcurrency:number|null;readonly nodeTestConcurrency:number|null};readonly workspaceRoot?:string;readonly functions?:ReadonlyMap<string,TemplateFunction>;readonly intent?:InvocationIntent;readonly impactedModules?:ReadonlySet<string>;readonly changedModules?:ReadonlySet<string>|null;readonly profileDurations?:ReadonlyMap<string,number>;readonly projectModuleNames?:ReadonlyMap<string,ReadonlySet<string>>}
type Frontier=ReadonlyMap<string,readonly string[]>;
interface Chunk extends Expansion {readonly entries:Frontier;readonly exits:Frontier}
interface ResolvedMember {readonly member:ScriptMember;readonly script:Script;readonly name:string}
interface Group {readonly members:readonly ScriptMember[];readonly script:Script;readonly name:string;readonly id:number}
const compare=(a:string,b:string)=>a<b?-1:a>b?1:0;
const contextual=<T>(label:string,result:ErrorsOr<T>):ErrorsOr<T>=>isErrors(result)?{...result,errors:result.errors.map(e=>label+': '+e)}:result;
const joinFrontiers=(frontiers:readonly Frontier[]):Frontier=>{
    const map=new Map<string,Set<string>>();
    for(const frontier of frontiers)for(const [member,ids] of frontier){
        const set=map.get(member)??new Set<string>();for(const id of ids)set.add(id);map.set(member,set);
    }
    return new Map([...map].map(([member,ids])=>[member,[...ids]]));
};
const combineChunks=(chunks:readonly Chunk[]):Chunk=>({
    candidates:chunks.flatMap(c=>c.candidates),edges:chunks.flatMap(c=>c.edges),
    entries:joinFrontiers(chunks.map(c=>c.entries)),exits:joinFrontiers(chunks.map(c=>c.exits))
});
const leaf=(candidate:Candidate):Chunk=>{
    const names=candidate.target.module===null?candidate.members:[candidate.target.module];
    const boundaries=new Map(names.map(name=>[name,[candidate.id]]));
    return {candidates:[candidate],edges:[],entries:boundaries,exits:boundaries};
};
// The actual child membership is derived after grouping, never a key.
const derivedGroupKeys=new Set(['workspaceModules','selectedModuleNames','changedModuleNames','impactedModuleNames','impactedModuleDirectories','validationModuleNames','validationModuleDirectories','hasValidationModules','allValidationModules']);
const programCompatibility=(variables:DocumentObject)=>Object.fromEntries(Object.entries(variables).filter(([key])=>!derivedGroupKeys.has(key)));
function sameGroup(a:ResolvedMember,b:ResolvedMember,sameScriptData:CompositionOptions['sameScriptData']):boolean{
    return a.name===b.name && a.member.projectDirectory===b.member.projectDirectory &&
        sameScriptData(a.script,b.script) && sameScriptData(a.member.contributionNames,b.member.contributionNames) &&
        sameScriptData(programCompatibility(a.member.programVariables),programCompatibility(b.member.programVariables));
}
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
/** An explicitly exclusive workspace operation with the same resolved action
 * at the same call site is one operation, even across compatible subsets with
 * different inherited bundles. Keep every member's prerequisites and consumers.
 * Ordinary global operations (especially report producers) remain grouped. */
function coalesceWorkspaceSingletons(expansion:Expansion,sameScriptData:CompositionOptions['sameScriptData']):Expansion {
    const candidates:Candidate[]=[],aliases=new Map<string,string>();
    for(const c of expansion.candidates){
        const previous=c.singleton&&c.target.scope==='workspace'&&c.action.kind==='ready'&&!c.action.results?.length
            ?candidates.find(n=>n.singleton&&n.target.scope==='workspace'&&n.action.kind==='ready'&&
                n.rootScript===c.rootScript&&n.step===c.step&&sameScriptData(n.path,c.path)&&sameScriptData(n.action,c.action))
            :undefined;
        if(previous){
            aliases.set(c.id,previous.id);
            candidates[candidates.indexOf(previous)]={...previous,members:[...new Set([...previous.members,...c.members])].sort(compare)};
        }else candidates.push(c);
    }
    if(!aliases.size)return expansion;
    return {candidates,edges:expansion.edges.map(([from,to,reasons])=>[aliases.get(from)??from,aliases.get(to)??to,reasons])};
}

/** Pure recursive DAG substitution. Every child call exposes entry and exit
 * frontiers by member, not a global generation barrier or wrapper command. */
export function expandScriptComposition(rootScript:string,inputMembers:readonly ScriptMember[],options:CompositionOptions):ErrorsOr<Expansion>{
    const intent=options.intent??defaultInvocationIntent;
    // Invocation knowledge is authoritative in both scopes and every nested call.
    // Replace authored options before grouping so they cannot split workspace work.
    const knowledge={options:{mode:intent.mode,clean:intent.clean,linksOrder:intent.linksOrder??null}};
    const runtime=options.runtime??{localWorkers:null,pnpmWorkspaceConcurrency:null,nodeTestConcurrency:null};
    const members=inputMembers.map(member=>({...member,variables:{...mergeVariables(member.variables,knowledge),runtime},
        programVariables:{...mergeVariables(member.programVariables,knowledge),runtime}}));
    if(!members.length)return errors('No selected modules');
    if(new Set(members.map(m=>m.name)).size!==members.length)return errors('Duplicate selected module identities');
    const functions=options.functions??defaultFunctions;
    let nextGroup=1;
    const candidate=(group:Group,path:readonly CallSite[],step:Step,scope:Scope,module:string|null,action:Candidate['action']):Candidate=>({
        id:JSON.stringify([rootScript,path,step.id,group.id,module]),group:group.id,rootScript,path,step:step.id,
        ...(step.policy.profilePartition?{profilePartition:true}:{}),
        target:{scope,module},members:group.members.map(m=>m.name),singleton:step.policy.singleton===true,linksOrder:scope==='module'&&!(action.kind==='skipped'&&action.reference)?intent.linksOrder??step.policy.linksOrder:step.policy.linksOrder,action
    });
    const dictionary=(group:Group,member:ScriptMember,scope:Scope):DocumentObject=>{
        const impacted=group.members.filter(m=>options.impactedModules?.has(m.name)??true);
        const directories=(members:readonly ScriptMember[])=>members.map(m=>options.paths.relative(m.projectDirectory,m.directory).split(options.paths.sep).join('/')||'.');
        const changed=options.changedModules;
        const validation=intent.mode==='build'?group.members:impacted;
        const projectModules=options.projectModuleNames?.get(member.projectDirectory);
        const allValidationModules=projectModules!==undefined&&validation.length>0&&
            validation.length===projectModules.size&&validation.every(m=>projectModules.has(m.name));
        const workspaceModules=group.members.map(m=>({name:m.name,directory:directories([m])[0]!,module:m.variables.module??{}}));
        return mergeVariables(scope==='workspace'?member.programVariables:member.variables,{
            workspaceModules,
            selectedModuleNames:group.members.map(m=>m.name),
            changedModuleNames:changed==null?null:group.members.filter(m=>changed.has(m.name)).map(m=>m.name),
            impactedModuleNames:impacted.map(m=>m.name),
            impactedModuleDirectories:directories(impacted),
            validationModuleNames:validation.map(m=>m.name),
            hasValidationModules:validation.length>0,allValidationModules,
            validationModuleDirectories:directories(validation)
        });
    };
    const skipped=(group:Group,path:readonly CallSite[],step:Step,scope:Scope,module:string|null,reason:SkipReason,reference:boolean)=>
        leaf(candidate(group,path,step,scope,module,{kind:'skipped',reason,reference}));
    function expandNamed(requested:readonly {member:ScriptMember;name:string}[],path:readonly CallSite[],active:readonly string[]):ErrorsOr<Chunk>{
        const resolved=flattenArrayOfErrorsOr(requested.map(({member,name}):ErrorsOr<ResolvedMember>=>{
            if(active.includes(name))return errors(member.name+': recursive script reference: '+[...active,name].join(' -> '));
            const fragment=Object.hasOwn(member.scripts,name)?member.scripts[name]:undefined;
            if(!fragment)return errors(member.name+': missing referenced script '+name);
            return mapErrorsOr(contextual(member.name,resolveScript(member.syntax,name,fragment)),script=>({member,name,script}));
        }));
        return flatMapErrorsOr(resolved,items=>{
            const partitions:ResolvedMember[][]=[];
            for(const item of [...items].sort((a,b)=>compare(a.name,b.name)||compare(a.member.name,b.member.name))){
                const existing=partitions.find(group=>sameGroup(group[0]!,item,options.sameScriptData));
                if(existing)existing.push(item);else partitions.push([item]);
            }
            return mapErrorsOr(flattenArrayOfErrorsOr(partitions.map(partition=>{
                const first=partition[0]!,group:Group={id:nextGroup++,name:first.name,script:first.script,members:partition.map(i=>i.member)};
                return expandGroup(group,path,[...active,first.name]);
            })),combineChunks);
        });
    }
    function concrete(group:Group,path:readonly CallSite[],step:Step,action:Extract<Step['action'],{scope:Scope}>):ErrorsOr<Chunk>{
        if(step.policy.selectModules===undefined)return partitioned(group,path,step,action);
        // Evaluate the template against the compatible group, then use that
        // exact subset for impact selection, profiling, commands and reports.
        const representative=group.members[0]!;
        const label=group.name+' step '+step.id+'.selectModules';
        return contextual(label,flatMapErrorsOr(compileValueTemplate(step.policy.selectModules,functions),evaluate=>
            flatMapErrorsOr(evaluate(dictionary(group,representative,'workspace')),names=>{
                if(!Array.isArray(names)||names.some(n=>typeof n!=='string')||new Set(names).size!==names.length)
                    return errors('expected an array of distinct module names');
                const known=new Set(group.members.map(m=>m.name));
                if(names.some(n=>!known.has(n as string)))return errors('selection contains a module outside the workspace group');
                const wanted=new Set(names),included=group.members.filter(m=>wanted.has(m.name)),excluded=group.members.filter(m=>!wanted.has(m.name));
                const omit=excluded.length?[skipped({...group,id:nextGroup++,members:excluded},path,step,'workspace',null,'rejected',false)]:[];
                if(!included.length)return value(combineChunks(omit));
                return mapErrorsOr(partitioned({...group,members:included},path,step,action),chunk=>combineChunks([...omit,chunk]));
            })));
    }
    function partitioned(group:Group,path:readonly CallSite[],step:Step,action:Extract<Step['action'],{scope:Scope}>):ErrorsOr<Chunk>{
        const policy=step.policy.profilePartition;
        if(!policy||!options.profileDurations)return concreteUnpartitioned(group,path,step,action);
        const validation=group.members.filter(m=>intent.mode==='build'||(options.impactedModules?.has(m.name)??true));
        const partitions=partitionByProfile(validation,m=>options.profileDurations!.get(profileDurationKey(m.name,group.name,step.id)),policy,group.members);
        if(partitions.length<=1)return concreteUnpartitioned(group,path,step,action);
        // Each group has its own dictionary, filters, log and report targets.
        return flatMapErrorsOr(flattenArrayOfErrorsOr(partitions.map(members=>
            concreteUnpartitioned({...group,id:nextGroup++,members},path,step,action))),chunks=>{
            const combined=combineChunks(chunks);
            const reports=combined.candidates.flatMap(c=>c.action.kind==='ready'?c.action.reports??[]:[]);
            return mapErrorsOr(validateReportPaths(options.paths,options.workspaceRoot??group.members[0]!.projectDirectory,reports),()=>combined);
        });
    }
    function concreteUnpartitioned(group:Group,path:readonly CallSite[],step:Step,action:Extract<Step['action'],{scope:Scope}>):ErrorsOr<Chunk>{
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
                    const validation=group.members.filter(m=>intent.mode==='build'||(options.impactedModules?.has(m.name)??true));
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
    function reference(group:Group,path:readonly CallSite[],step:Step,source:string,active:readonly string[]):ErrorsOr<Chunk>{
        type Decision={readonly member:ScriptMember;readonly name:string}|{readonly omitted:Chunk};
        const choices=flattenArrayOfErrorsOr(group.members.map(member=>{
            const dict=dictionary(group,member,'module');
            return contextual(group.name+' reference '+step.id+' ('+member.name+')',
                flatMapErrorsOr(eligibility(options.platform,dict,step.policy,functions),(reason):ErrorsOr<Decision>=>{
                    if(reason!==undefined){
                        // A skipped reference does not assert a hypothetical singleton or ordering policy.
                        const clean={...step,policy:{...step.policy,singleton:null,linksOrder:false}};
                        return value({omitted:skipped(group,path,clean,'module',member.name,reason,true)});
                    }
                    const p=step.policy;
                    if(p.directory!==null||p.linksOrder||p.make||p.singleton===true||p.status||!p.stopOnError)
                        return errors('Active script reference cannot override concrete execution policy');
                    return mapErrorsOr(renderRequired(dict,source,functions),name=>({member,name}));
                }));
        }));
        return flatMapErrorsOr(choices,decisions=>{
            const omissions=decisions.flatMap(d=>'omitted' in d?[d.omitted]:[]);
            const requests=decisions.flatMap(d=>'member' in d?[d]:[]);
            // Distinct templated script names at a call site have distinct paths.
            const names=[...new Set(requests.map(r=>r.name))].sort(compare);
            return mapErrorsOr(flattenArrayOfErrorsOr(names.map(name=>expandNamed(requests.filter(r=>r.name===name),[...path,{step:step.id,script:name}],active))),
                children=>combineChunks([...omissions,...children]));
        });
    }
    function expandGroup(group:Group,path:readonly CallSite[],active:readonly string[]):ErrorsOr<Chunk>{
        const steps=group.script.steps;
        const chunks=flattenArrayOfErrorsOr(steps.map(step=>mapErrorsOr('script' in step.action
            ?reference(group,path,step,step.action.script,active):concrete(group,path,step,step.action),
            chunk=>[step.id,chunk] as const)));
        return mapErrorsOr(chunks,entries=>{
            const byStep=new Map(entries),combined=combineChunks(entries.map(([,chunk])=>chunk));
            const edges:CandidateEdge[]=[...combined.edges],required=new Set<number>();
            for(const step of steps)for(const prerequisite of step.dependsOn){
                required.add(prerequisite);
                for(const [member,targets] of byStep.get(step.id)!.entries)
                    for(const from of targets)for(const to of byStep.get(prerequisite)!.exits.get(member)??[])
                        edges.push(edge(from,to,'script'));
            }
            return {...combined,edges,entries:joinFrontiers(steps.filter(s=>s.dependsOn.length===0).map(s=>byStep.get(s.id)!.entries)),
                exits:joinFrontiers(steps.filter(s=>!required.has(s.id)).map(s=>byStep.get(s.id)!.exits))};
        });
    }
    const missing=members.filter(m=>!Object.hasOwn(m.scripts,rootScript));
    const present=members.filter(m=>Object.hasOwn(m.scripts,rootScript));
    // A wholly absent script is a single invocation error, not a partial
    // selection. In failing mode an empty probe is deliberately a no-op.
    if(!present.length)return intent.mode==='failing'?value({candidates:[],edges:[]}):errors('Script '+rootScript+' is not defined in selected modules');
    const warnings=missing.map(m=>'Script '+rootScript+' is not defined for module '+m.name);
    return flatMapErrorsOr({value:present,...(warnings.length?{warnings}:{})},present=>
        mapErrorsOr(expandNamed(present.map(member=>({member,name:rootScript})),[],[]),({candidates,edges})=>coalesceWorkspaceSingletons({candidates,edges},options.sameScriptData)));
}
