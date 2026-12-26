import {errors,value,flatMapErrorsOr,mapErrorsOr,flattenArrayOfErrorsOr,isErrors} from '@laoban/errors';
import type {ErrorsOr} from '@laoban/errors';
import {mergeContributions} from '@laoban/config-discovery';
import type {DocumentObject,PathOperations} from '@laoban/config-discovery';
import {contextProgramVariables,moduleDirectoryAbsolute,mergeVariables} from '@laoban/module-discovery';
import type {ModuleContext} from '@laoban/module-discovery';
import {resolveScript} from '@laoban/script-config';
import type {Script,Step} from '@laoban/script-config';
import {defaultFunctions} from '@laoban/template';
import {eligibility,renderRequired} from './preparation';
import {edge,isReady} from './plan';
import {defaultInvocationIntent} from './intent';
import type {Candidate,CandidateEdge,CallSite,Expansion} from './plan';
import type {ScriptMember,ScriptRequest,CompositionOptions,Group,Chunk,ConcreteAction,WorkspacePartitionDecision} from './composition-model';
import {contextual,joinFrontiers,combineChunks,partitionGroup} from './composition-model';
import {createGroupDictionary,selectWorkspaceMembers,validationMembers} from './composition-selection';
import {capacityPartitions,dependencyPartitions,profilePartitions} from './workspace-partition';
import {createStepMaterialiser} from './composition-materialisation';

export type {ScriptMember,ScriptRequest,CompositionOptions} from './composition-model';
export {validateReportPaths} from './composition-materialisation';

export function withArguments(args:readonly string[],variables:DocumentObject):DocumentObject {
    return {...Object.fromEntries(Object.entries(variables).filter(([key])=>!/^args\d+$/.test(key))),
        args:[...args],...Object.fromEntries(args.map((arg,i)=>['args'+i,arg]))};
}
export function scriptMemberFromContext(paths:PathOperations,context:ModuleContext,request:ScriptRequest,args:readonly string[]):ScriptMember{
    const scripts=mergeContributions(context.contributions);
    return {name:context.module.name,projectDirectory:context.project.directory,directory:moduleDirectoryAbsolute(paths,context.project,context.module),
        variables:withArguments(args,context.variables),programVariables:withArguments(args,contextProgramVariables(paths,context)),
        contributionNames:context.contributions.filter(c=>c.included).map(c=>c.name),syntax:context.executorSyntax,
        scripts:'name' in request?scripts:{...scripts,run:{description:'Ad-hoc command',defaults:{},steps:[{command:request.command,options:{}}]}}};
}
interface ResolvedMember {readonly member:ScriptMember;readonly script:Script;readonly name:string}
const compare=(a:string,b:string)=>a<b?-1:a>b?1:0;
// The actual child membership is derived after grouping, never a key.
const derivedGroupKeys=new Set(['profileIsolated','workspaceModules','selectedModuleNames','changedModuleNames','impactedModuleNames','impactedModuleDirectories','validationModuleNames','validationModuleDirectories','hasValidationModules','allValidationModules','workspaceSelectionKnown','excludedValidationModuleDirectories']);
const programCompatibility=(variables:DocumentObject)=>Object.fromEntries(Object.entries(variables).filter(([key])=>!derivedGroupKeys.has(key)));
function sameGroup(a:ResolvedMember,b:ResolvedMember,sameScriptData:CompositionOptions['sameScriptData']):boolean{
    return a.name===b.name && a.member.projectDirectory===b.member.projectDirectory &&
        sameScriptData(a.script,b.script) && sameScriptData(a.member.contributionNames,b.member.contributionNames) &&
        sameScriptData(programCompatibility(a.member.programVariables),programCompatibility(b.member.programVariables));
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
    const runtime={isolatedNodeTestConcurrency:null,...(options.runtime??{localWorkers:null,pnpmWorkspaceConcurrency:null,nodeTestConcurrency:null})};
    const members=inputMembers.map(member=>({...member,variables:{...mergeVariables(member.variables,knowledge),runtime},
        programVariables:{...mergeVariables(member.programVariables,knowledge),runtime}}));
    if(!members.length)return errors('No selected modules');
    if(new Set(members.map(m=>m.name)).size!==members.length)return errors('Duplicate selected module identities');
    const functions=options.functions??defaultFunctions;
    let nextGroup=1;
    const initName='initEnvironment';
    const initPath:readonly CallSite[]=[{step:0,script:initName}];
    const requiredProjects=new Map<string,Set<ScriptMember>>();
    const isInitialising=(path:readonly CallSite[])=>rootScript===initName||path.some(site=>site.script===initName);

    const dictionary=createGroupDictionary(options,intent);
    const {skipped,preview,effectiveOrder,materialisePartitions}=createStepMaterialiser(rootScript,options,intent,functions,dictionary,()=>nextGroup++);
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
    function concrete(group:Group,path:readonly CallSite[],step:Step,action:ConcreteAction):ErrorsOr<Chunk>{
        if(step.policy.selectModules===undefined)return partitioned(group,path,step,action,group.members.length===members.length);
        const label=group.name+' step '+step.id+'.selectModules';
        return contextual(label,flatMapErrorsOr(selectWorkspaceMembers(group,step.policy.selectModules,dictionary,functions),({included,excluded})=>{
            const omit=excluded.length?[skipped({...group,id:nextGroup++,members:excluded},path,step,'workspace',null,'rejected',false)]:[];
            if(!included.length)return value(combineChunks(omit));
            return mapErrorsOr(partitioned({...group,members:included},path,step,action,group.members.length===members.length),chunk=>combineChunks([...omit,chunk]));
        }));
    }
    function partitioned(group:Group,path:readonly CallSite[],step:Step,action:ConcreteAction,soleGroup:boolean):ErrorsOr<Chunk>{
        const profile=profilePartitions(group,step,options,intent);
        const order=action.scope==='workspace'&&(step.policy.commandPartition||step.policy.profilePartition)?effectiveOrder(step,'workspace'):false;
        const materialise=(partitions:WorkspacePartitionDecision)=>step.policy.commandPartition
            ?flatMapErrorsOr(capacityPartitions(group,partitions,options,intent,action.executor,g=>preview(g,step,action)),
                decision=>materialisePartitions(group,path,step,action,decision))
            :materialisePartitions(group,path,step,action,partitions);
        if(!order)return !step.policy.commandPartition?materialisePartitions(group,path,step,action,profile):
            contextual(group.name+' step '+step.id+' (workspace capacity)',materialise(profile));
        // Respect the original guard before deriving ordering knowledge. A
        // skipped workspace operation is transparent to link traversal.
        // Probes are speculative; report warnings only when materialising final commands.
        const probe=(child:Group)=>{
            const result=preview(child,step,action);
            return isErrors(result)?result:value(result.value);
        };
        return contextual(group.name+' step '+step.id+' (workspace links order)',flatMapErrorsOr(probe(group),request=>{
            if(!request)return materialisePartitions(group,path,step,action,{kind:'unchanged'});
            if(!validationMembers(group,options,intent).length)return value(skipped(group,path,step,'workspace',null,'unaffected',false));
            return flatMapErrorsOr(dependencyPartitions(group,profile,order,options,intent),partitions=>{
                // A tool may explicitly own ordering in one native command.
                // This is safe only when the original compatible group covers
                // every invocation member, no profile split is needed, and
                // the exact command fits. After linked selection expands, this
                // decision is recomputed; otherwise use independent layers.
                const delegated=soleGroup&&profile.kind==='unchanged'&&step.policy.nativeLinksOrder===order;
                const fits=delegated?options.commandCapacity?.(action.executor,request)??errors('Command capacity port is unavailable'):value(false);
                if(isErrors(fits))return fits;
                if(fits.value)return mapErrorsOr(materialisePartitions(group,path,step,action,{kind:'unchanged'}),chunk=>({
                    ...chunk,candidates:chunk.candidates.map(c=>c.action.kind==='ready'?{...c,nativeLinksOrder:order}:c)
                }));
                if(partitions.kind==='unchanged')return materialise(partitions);
                // Do not silently drop eligible members when a group-dependent
                // guard changes as a consequence of dependency partitioning.
                const checks=flattenArrayOfErrorsOr(partitions.groups.map(members=>{
                    const child=partitionGroup(group,partitions,members);
                    return flatMapErrorsOr(probe(child),request=>
                        request||!validationMembers(child,options,intent).length?value(undefined):
                            errors('linksOrder changed step eligibility for '+members.map(m=>m.name).join(', ')));
                }));
                return flatMapErrorsOr(checks,()=>mapErrorsOr(materialise(partitions),chunk=>{
                    // Profile splitting can omit unaffected members. Retain their
                    // script frontiers without producing a command or metrics.
                    const partitioned=new Set(partitions.groups.flatMap(members=>members.map(m=>m.name)));
                    const omitted=group.members.filter(m=>!partitioned.has(m.name));
                    return omitted.length?combineChunks([skipped({...group,id:nextGroup++,members:omitted},path,step,'workspace',null,'unaffected',false),chunk]):chunk;
                }));
            });
        }));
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
        if(group.script.requiresInit&&isInitialising(path))
            return errors(group.name+': '+initName+' cannot require environment initialisation');
        const steps=group.script.steps;
        const chunks=flattenArrayOfErrorsOr(steps.map(step=>mapErrorsOr('script' in step.action
            ?reference(group,path,step,step.action.script,active):concrete(group,path,step,step.action),
            chunk=>[step.id,chunk] as const)));
        return mapErrorsOr(chunks,entries=>{
            const byStep=new Map(entries),combined=combineChunks(entries.map(([,chunk])=>chunk));
            if(group.script.requiresInit&&combined.candidates.some(isReady)){
                const project=group.members[0]!.projectDirectory;
                const required=requiredProjects.get(project)??new Set<ScriptMember>();
                for(const member of group.members)required.add(member);
                requiredProjects.set(project,required);
            }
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
    // The environment is project-owned. Resolve one definition across the
    // contributing members instead of scheduling an install per bundle/group.
    function expandInitialiser(project:string,participants:readonly ScriptMember[],path:readonly CallSite[]=initPath):ErrorsOr<Chunk>{
        const resolved=flattenArrayOfErrorsOr(participants.map(member=>{
            const fragment=Object.hasOwn(member.scripts,initName)?member.scripts[initName]:undefined;
            return fragment?contextual(member.name,resolveScript(member.syntax,initName,fragment)):
                errors(project+': requiresInit is true but '+initName+' is not defined for '+member.name);
        }));
        return flatMapErrorsOr(resolved,scripts=>{
            const script=scripts[0]!;
            if(scripts.some(other=>!options.sameScriptData(script,other)))
                return errors(project+': conflicting '+initName+' script definitions');
            const group:Group={id:nextGroup++,name:initName,script,members:participants};
            return mapErrorsOr(expandGroup(group,path,[initName]),chunk=>({
                ...chunk,candidates:chunk.candidates.map(candidate=>isReady(candidate)?
                    {...candidate,action:{...candidate.action,stopOnError:true}}:candidate)
            }));
        });
    }
    function withInitialisers(main:Chunk):ErrorsOr<Expansion>{
        return mapErrorsOr(flattenArrayOfErrorsOr([...requiredProjects].map(([project,participants])=>{
            const names=new Set(members.filter(member=>member.projectDirectory===project).map(member=>member.name));
            const targets=main.candidates.filter(c=>c.members.some(name=>names.has(name)));
            if(targets.some(c=>c.path.some(site=>site.script===initName)))
                return errors(project+': use requiresInit instead of an explicit '+initName+' reference in this invocation');
            return mapErrorsOr(expandInitialiser(project,[...participants]),init=>{
                const exits=[...new Set([...init.exits.values()].flat())];
                return {...init,edges:[...init.edges,...targets.flatMap(target=>exits.map(exit=>edge(target.id,exit,'requiresInit')))]};
            });
        })),initialisers=>coalesceWorkspaceSingletons({
                candidates:[...initialisers.flatMap(init=>init.candidates),...main.candidates],
                edges:[...initialisers.flatMap(init=>init.edges),...main.edges]
            },options.sameScriptData));
    }
    const missing=members.filter(m=>!Object.hasOwn(m.scripts,rootScript));
    const present=members.filter(m=>Object.hasOwn(m.scripts,rootScript));
    // A wholly absent script is a single invocation error, not a partial
    // selection. In failing mode an empty probe is deliberately a no-op.
    if(!present.length)return intent.mode==='failing'?value({candidates:[],edges:[]}):errors('Script '+rootScript+' is not defined in selected modules');
    const warnings=missing.map(m=>'Script '+rootScript+' is not defined for module '+m.name);
    return flatMapErrorsOr({value:present,...(warnings.length?{warnings}:{})},present=>{
        if(rootScript===initName){
            const projects=[...new Set(present.map(member=>member.projectDirectory))];
            return mapErrorsOr(flattenArrayOfErrorsOr(projects.map(project=>
                expandInitialiser(project,present.filter(member=>member.projectDirectory===project),[]))),combineChunks);
        }
        return flatMapErrorsOr(expandNamed(present.map(member=>({member,name:rootScript})),[],[]),withInitialisers);
    });
}
