import {errors,isErrors,flatMapErrorsOr,mapErrorsOr} from '@laoban/errors';
import type {ErrorsOr} from '@laoban/errors';
import {moduleContextsMatching, buildModuleGraph,ownedModules} from '@laoban/module-discovery';
import type {LoadedWorkspace,ModulePredicate,ModuleContext,ModuleGraph,LinkKind} from '@laoban/module-discovery';
import {dependencyClosure,reverseGraph} from '@laoban/graph';
import {expandScriptComposition,scriptMemberFromContext} from './composition';
import type {ScriptRequest,CompositionOptions} from './composition';
import {edge,occurrence,restrictExpansion} from './plan';
import type {Candidate,Expansion,CandidateEdge} from './plan';

// Workspace links apply to actual validation membership, not unaffected
// members retained solely as script frontiers. A skipped workspace operation
// is transparent; module skips retain the existing ordering semantics.
const linkMembers=(c:Candidate):readonly string[]=>c.target.module!==null?[c.target.module]:
    c.action.kind==='ready'?c.action.validationMembers??c.members:[];
const orderedSeeds=(expanded:Expansion,order?:true|'reverse',closure=false)=>[...new Set(expanded.candidates.flatMap(c=>c.linksOrder&&(!closure||!c.exactLinksSelection)&&(order===undefined||c.linksOrder===order)?linkMembers(c):[]))];
const slot=(candidate:Candidate,name:string)=>JSON.stringify([occurrence(candidate),name]);
/** Wire equivalent concrete occurrences, even across incompatible groups.
 * Follow transparent modules and retain skipped call placeholders. */
export function wireModuleLinks(graph:ModuleGraph,expanded:Expansion):Expansion {
    const indexed=new Map(expanded.candidates.flatMap(c=>linkMembers(c).map(name=>[slot(c,name),c] as const)));
    const skipped=new Map(expanded.candidates.flatMap(c=>c.target.module!==null&&c.action.kind==='skipped'&&c.action.reference?[[slot(c,c.target.module),c] as const]:[]));
    const edges:CandidateEdge[]=[...expanded.edges];
    for(const c of expanded.candidates){
        if(!c.linksOrder)continue;
        const adjacency=c.linksOrder==='reverse'?graph.incoming:graph.outgoing;
        const pending=linkMembers(c).flatMap(member=>[...adjacency.get(member)??[]].map(([name,kinds])=>[name,new Set(kinds)] as const));
        const visited=new Map<string,Set<LinkKind>>();
        while(pending.length){
            const [name,kinds]=pending.pop()!;
            const equivalent=indexed.get(slot(c,name));
            const reasons=[...kinds].map(k=>'links:'+k);
            if(equivalent){
                if(equivalent.id!==c.id||c.nativeLinksOrder!==c.linksOrder)
                    edges.push(edge(c.id,equivalent.id,...reasons));
                continue;
            }
            const previous=visited.get(name)??new Set<LinkKind>(),combined=new Set([...previous,...kinds]);
            for(let i=0;i<c.path.length;i++){
                const parent={...c,path:c.path.slice(0,i),step:c.path[i]!.step};
                const omitted=skipped.get(slot(parent,name));
                if(omitted)edges.push(edge(c.id,omitted.id,...[...combined].map(k=>'links:'+k)));
            }
            if(combined.size===previous.size)continue;
            visited.set(name,combined);
            for(const [next,labels] of adjacency.get(name)??[])pending.push([next,new Set([...combined,...labels])]);
        }
    }
    return {...expanded,edges};
}
export function expandWorkspaceRequest(workspace:LoadedWorkspace,request:ScriptRequest,args:readonly string[],matches:ModulePredicate,options:CompositionOptions):ErrorsOr<Expansion>{
    return flatMapErrorsOr(moduleContextsMatching(options.paths,matches,workspace),initial=>{
        const name='name' in request?request.name:'run';
        // Compare each concrete group's validation set to the entire project,
        // not just the modules surviving selection or compatible grouping.
        const projectModuleNames=new Map(workspace.projects.map(p=>[p.identity.directory,new Set(p.modules.map(m=>m.name))]));
        let cachedGraph:ErrorsOr<ModuleGraph>|undefined;
        const moduleGraph=()=>cachedGraph??=buildModuleGraph(options.paths,workspace.projects.flatMap(p=>ownedModules(p.key,p.identity,p.modules)));
        const expand=(contexts:readonly ModuleContext[])=>expandScriptComposition(name,contexts.map(c=>scriptMemberFromContext(options.paths,c,request,args)),{...options,workspaceRoot:workspace.root,projectModuleNames,moduleGraph});
        const selected=new Set(initial.map(c=>c.module.name)),contexts=[...initial],known=new Set(selected);
        let expanded=expand(contexts);
        if(isErrors(expanded)||!orderedSeeds(expanded.value).length)return expanded;
        const graph=moduleGraph();
        if(isErrors(graph))return graph;
        // Failure retries are exact selections. Preserve links ordering among
        // selected modules (including through hidden nodes), but do not add prerequisites.
        if(options.intent?.mode==='failing')return mapErrorsOr(expanded,candidates=>wireModuleLinks(graph.value,candidates));
        const warnings:string[]=[];
        for(;;){
            if(isErrors(expanded))return {...expanded,...(warnings.length?{warnings:[...warnings,...expanded.warnings??[]]}:{})};
            const forward=dependencyClosure(graph.value,orderedSeeds(expanded.value,true,true));
            const reverse=dependencyClosure(reverseGraph(graph.value),orderedSeeds(expanded.value,'reverse',true));
            if(!forward||!reverse)return errors('Unknown module in links ordering');
            const extra=new Set([...forward,...reverse].filter(n=>!known.has(n)));
            if(!extra.size){
                return flatMapErrorsOr({...expanded,...(warnings.length?{warnings:[...warnings,...expanded.warnings??[]]}:{})},
                    candidates=>restrictExpansion(wireModuleLinks(graph.value,candidates),selected));
            }
            const more=moduleContextsMatching(options.paths,(_,m)=>extra.has(m.name),workspace);
            warnings.push(...more.warnings??[]);
            if(isErrors(more))return {...more,warnings};
            contexts.push(...more.value);for(const c of more.value)known.add(c.module.name);
            expanded=expand(contexts);
        }
    });
}
