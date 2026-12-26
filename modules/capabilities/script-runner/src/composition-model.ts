import {isErrors} from '@laoban/errors';
import type {ErrorsOr} from '@laoban/errors';
import type {DocumentObject,PathOperations} from '@laoban/config-discovery';
import type {ScriptFragments,Script,ExecutorSyntax,Step,Scope} from '@laoban/script-config';
import type {ModuleGraph} from '@laoban/module-discovery';
import type {CommandCapacity} from '@laoban/execution';
import type {TemplateFunction} from '@laoban/template';
import type {InvocationIntent} from './intent';
import type {Candidate,Expansion} from './plan';

export interface ScriptMember {
    readonly name:string; readonly projectDirectory:string; readonly directory:string;
    readonly variables:DocumentObject; readonly programVariables:DocumentObject;
    readonly contributionNames:readonly string[]; readonly scripts:ScriptFragments; readonly syntax:ExecutorSyntax;
}
export type ScriptRequest={readonly name:string}|{readonly command:string};
export interface CompositionOptions {readonly moduleGraph?:()=>ErrorsOr<ModuleGraph>;readonly commandCapacity?:CommandCapacity;readonly paths:PathOperations;readonly platform:string;readonly sameScriptData:(a:unknown,b:unknown)=>boolean;readonly runtime?:{readonly localWorkers:number;readonly pnpmWorkspaceConcurrency:number|null;readonly nodeTestConcurrency:number|null;readonly isolatedNodeTestConcurrency?:number|null};readonly workspaceRoot?:string;readonly functions?:ReadonlyMap<string,TemplateFunction>;readonly intent?:InvocationIntent;readonly impactedModules?:ReadonlySet<string>;readonly changedModules?:ReadonlySet<string>|null;readonly profileDurations?:ReadonlyMap<string,number>;readonly projectModuleNames?:ReadonlyMap<string,ReadonlySet<string>>;readonly workspaceSelectionDirectories?:ReadonlyMap<string,readonly string[]>}
type Frontier=ReadonlyMap<string,readonly string[]>;
export interface Chunk extends Expansion {readonly entries:Frontier;readonly exits:Frontier}
export interface Group {readonly members:readonly ScriptMember[];readonly script:Script;readonly name:string;readonly id:number;readonly profileIsolated?:boolean}
/** Unchanged preserves the original group identity and membership, even
 * when make/failing selects fewer validation modules. A split provides
 * separate groups in materialisation order. */
export type WorkspacePartitionDecision={readonly kind:'unchanged'}|{readonly kind:'split';readonly groups:readonly (readonly ScriptMember[])[];readonly isolatedModules?:readonly string[]};

/** Only a singleton selected as a historical outlier gets the isolated policy. */
export const partitionGroup=(group:Group,decision:WorkspacePartitionDecision,members:readonly ScriptMember[]):Group=>({
    ...group,members,profileIsolated:decision.kind==='split'&&members.length===1&&decision.isolatedModules?.includes(members[0]!.name)===true
});

export type ConcreteAction=Extract<Step['action'],{scope:Scope}>;
export const contextual=<T>(label:string,result:ErrorsOr<T>):ErrorsOr<T>=>isErrors(result)?{...result,errors:result.errors.map(e=>label+': '+e)}:result;
export const joinFrontiers=(frontiers:readonly Frontier[]):Frontier=>{
    const map=new Map<string,Set<string>>();
    for(const frontier of frontiers)for(const [member,ids] of frontier){
        const set=map.get(member)??new Set<string>();for(const id of ids)set.add(id);map.set(member,set);
    }
    return new Map([...map].map(([member,ids])=>[member,[...ids]]));
};
export const combineChunks=(chunks:readonly Chunk[]):Chunk=>({
    candidates:chunks.flatMap(c=>c.candidates),edges:chunks.flatMap(c=>c.edges),
    entries:joinFrontiers(chunks.map(c=>c.entries)),exits:joinFrontiers(chunks.map(c=>c.exits))
});
export const leaf=(candidate:Candidate):Chunk=>{
    const names=candidate.target.module===null?candidate.members:[candidate.target.module];
    const boundaries=new Map(names.map(name=>[name,[candidate.id]]));
    return {candidates:[candidate],edges:[],entries:boundaries,exits:boundaries};
};
