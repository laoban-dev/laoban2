import type {PathOperations} from '@laoban/config-discovery';
import {dependantClosure, buildGraph, graphEdges} from '@laoban/graph';
import {flatMapErrorsOr, mapErrorsOr, value} from '@laoban/errors';
import type {ErrorsOr} from '@laoban/errors';
import {buildModuleGraph} from './module-graph';
import type {ModuleGraph,OwnedModule} from './module-graph';
import {moduleDirectoryAbsolute} from './knowledge';

/** Git paths are relative to the project root, not the shell's current folder. */
export type ChangeSet =
    | {readonly kind:'all'; readonly reason:string}
    | {readonly kind:'paths'; readonly baseline:'working-tree'|'last-commit'; readonly paths:readonly string[]};
export interface ModuleImpact {
    /** Null means no reliable change attribution is available. */
    readonly changed:readonly string[]|null;
    readonly fullValidation?:true;
    readonly affected:readonly string[];
    readonly reason:string;
}
const sorted=(names:Iterable<string>)=>[...new Set(names)].sort();
const contains=(directory:string,path:string)=>directory==='.'||path.startsWith(directory+'/');
const shared=(path:string)=>path.startsWith('.laoban/')||['package.json','pnpm-lock.yaml','pnpm-workspace.yaml','tsconfig.json','tsconfig.base.json','.npmrc','.gitignore'].includes(path);

/** Attribute to the innermost owner. Unknown/deleted modules and shared inputs
 * invalidate the project conservatively. Ripple only to consumers; unchanged
 * prerequisites are not impacted. */
export function moduleImpact(paths:PathOperations,root:string, members:readonly OwnedModule[], changes:ChangeSet,includePeerLinks=false,validatedGraph?:ModuleGraph):ErrorsOr<ModuleImpact> {
    const all=sorted(members.map(m=>m.module.name));
    const full=(reason:string,changed:readonly string[]|null=null):ErrorsOr<ModuleImpact>=>value({changed,affected:all,reason,fullValidation:true});
    if(changes.kind==='all')return full(changes.reason);
    if(!changes.paths.length)return value({changed:[],affected:[],reason:changes.baseline});
    const directories=members.map(m=>({name:m.module.name,file:m.module.file,
        directory:paths.relative(root,moduleDirectoryAbsolute(paths,m.project,m.module)).split(paths.sep).join('/')||'.'}))
        .sort((a,b)=>b.directory.length-a.directory.length);
    const parents=new Set(members.flatMap(m=>m.module.metadataParents??[]).map(file=>paths.relative(root,file).split(paths.sep).join('/')));
    const changed=new Set<string>();
    let fullReason:string|undefined;
    for(const path of changes.paths){
        if(shared(path)||parents.has(path)){fullReason??='Shared input: '+path;continue;}
        if(paths.isAbsolute(path)||path.split('/').some(p=>p==='..')){
            fullReason??='Unowned input: '+path;continue;
        }
        if(path.split('/').at(-1)==='module.laoban.yaml'&&!directories.some(d=>d.file===path)){
            fullReason??='Removed module marker: '+path;continue;
        }
        const owner=directories.find(d=>contains(d.directory,path));
        if(!owner){fullReason??='Unowned input: '+path;continue;}
        changed.add(owner.name);
    }
    if(fullReason!==undefined)return full(fullReason,sorted(changed));
    // Historical comparison already validated this exact set of members.
    // All edge kinds are relevant to attribution, so its graph needs no filtering.
    return flatMapErrorsOr(validatedGraph?value(validatedGraph):buildModuleGraph(paths,members),graph=>
        mapErrorsOr(includePeerLinks?value(graph):buildGraph([...graph.nodes],graphEdges(graph).filter(([, , kinds])=>kinds.has('links')||kinds.has('devLinks'))),ripple=>{
            const affected=dependantClosure(ripple,[...changed])!;
            return {changed:sorted(changed),affected:sorted(affected),reason:changes.baseline};
        }));
}
