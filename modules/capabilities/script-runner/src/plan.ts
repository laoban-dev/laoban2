import {buildGraphWith, graphEdges, graphKeyTypeclass, dependencyClosure} from '@laoban/graph';
import type {PathOperations} from '@laoban/config-discovery';
import type {LabelledGraph, GraphEdge} from '@laoban/graph';
import {topologicalSort, reduceAcyclicGraph, exclusiveVertices} from '@laoban/topological-sort';
import {errors, value, flatMapErrorsOr, mapErrorsOr, isErrors} from '@laoban/errors';
import type {ErrorsOr} from '@laoban/errors';
import type {GuardDecision, Scope, ResultDefinition, LinksOrder} from '@laoban/script-config';

export interface CallSite {readonly step: number; readonly script: string}
export type SkipReason = Exclude<GuardDecision,'passed'> | 'os-mismatch' | 'unaffected';
export interface PlannedReport {readonly definition:Extract<ResultDefinition,{file:string}>;readonly index:number;readonly module:string|null;readonly directory:string}
export interface Candidate {
    readonly id: string;
    readonly group: number;
    readonly profilePartition?:boolean;
    /** Commands implementing a partitionable workspace occurrence. */
    readonly workspacePartition?:true;
    /** Set only for a verified single native command that owns this direction. */
    readonly nativeLinksOrder?:Exclude<LinksOrder,false>;
    /** A native workflow orders the requested selection without widening it. */
    readonly exactLinksSelection?:true;
    readonly rootScript: string;
    readonly path: readonly CallSite[];
    readonly step: number;
    readonly stepName?: string;
    readonly target: {readonly scope: Scope; readonly module: string | null};
    readonly members: readonly string[];
    readonly singleton: boolean;
    readonly linksOrder: LinksOrder;
    readonly action: {readonly kind:'ready'; readonly executor:string; readonly command:string; readonly directory:string;
        readonly stopOnError:boolean; readonly status:boolean; readonly quiet?:boolean; readonly results?:readonly ResultDefinition[]; readonly validationMembers?:readonly string[]; readonly reports?:readonly PlannedReport[]}
        | {readonly kind:'skipped'; readonly reason:SkipReason; readonly reference:boolean};
}
export type ReadyCandidate = Candidate & {readonly action: Extract<Candidate['action'],{kind:'ready'}>};
export const isReady=(c:Candidate):c is ReadyCandidate=>c.action.kind==='ready';
export type Reasons = ReadonlySet<string>;
export type CandidateEdge = GraphEdge<string,Reasons>;
export interface Expansion {readonly candidates: readonly Candidate[]; readonly edges:readonly CandidateEdge[]}
export type CandidateGraph = LabelledGraph<string,Candidate,Reasons>;
export type ExecutionGraph = LabelledGraph<string,ReadyCandidate,Reasons>;
export interface ScheduledCommand {readonly kind:'command';readonly candidate:ReadyCandidate;readonly continueOnFail:boolean}
export interface AggregateOutcome {readonly kind:'aggregateOutcome';readonly partitions:readonly string[]}
export type ScheduledNode=ScheduledCommand|AggregateOutcome;
export type ScheduleGraph=LabelledGraph<string,ScheduledNode,Reasons>;

/** Partition failures are recorded by the ordinary visitor but released until
 * their logical workspace occurrence has finished. Keep intra-occurrence
 * ordering edges; only consumers outside the occurrence wait for its outcome.
 * A control node is not a command and has no executor, reports or log. */
export function aggregatePartitionOutcomes(graph:ExecutionGraph):ErrorsOr<ScheduleGraph>{
    const groups=new Map<string,string[]>();
    for(const [id,candidate] of graph.nodes){
        if(!candidate.workspacePartition)continue;
        const key=occurrence(candidate),members=groups.get(key)??[];
        members.push(id);groups.set(key,members);
    }
    const barriers=new Map<string,AggregateOutcome>(),partitionBarrier=new Map<string,string>();
    for(const [key,partitions] of groups){
        if(partitions.length<2)continue;
        const id=JSON.stringify(['aggregateOutcome',key]);
        barriers.set(id,{kind:'aggregateOutcome',partitions});
        for(const partition of partitions)partitionBarrier.set(partition,id);
    }
    const nodes:[string,ScheduledNode][]=[...graph.nodes].map(([id,candidate])=>[id,{kind:'command',candidate,continueOnFail:partitionBarrier.has(id)}]);
    const edges=graphEdges(graph).map(([from,to,reasons]):CandidateEdge=>{
        const barrier=partitionBarrier.get(to);
        return [from,barrier&&partitionBarrier.get(from)!==barrier?barrier:to,reasons];
    });
    for(const [id,barrier] of barriers){
        nodes.push([id,barrier]);
        for(const partition of barrier.partitions)edges.push(edge(id,partition,'aggregateOutcome'));
    }
    return buildGraphWith(union,nodes,edges);
}
const union = (a:Reasons,b:Reasons):Reasons => new Set([...a,...b]);
export const edge = (from:string,to:string,...reasons:string[]):CandidateEdge=>[from,to,new Set(reasons)];
export const occurrence=(c:Candidate):string=>JSON.stringify([c.rootScript,c.path,c.step]);
const compare=(a:string,b:string)=>a<b?-1:a>b?1:0;
export function compareCandidates(a:Candidate,b:Candidate):number {
    const root=compare(a.rootScript,b.rootScript);if(root)return root;
    const x=[...a.path,{step:a.step,script:''}],y=[...b.path,{step:b.step,script:''}];
    for(let i=0;i<Math.min(x.length,y.length);i++){
        const difference=x[i]!.step-y[i]!.step||compare(x[i]!.script,y[i]!.script);if(difference)return difference;
    }
    return x.length-y.length||a.group-b.group||compare(a.id,b.id);
}
export function candidateGraph(paths:Pick<PathOperations,'isAbsolute'>,expanded:Expansion):ErrorsOr<CandidateGraph> {
    const problems:string[]=[];
    const cardinality=new Map<string,number>(),requested=new Set<string>(),scopes=new Map<string,Set<Scope>>();
    for(const c of expanded.candidates){
        if(c.target.scope==='workspace'&&c.target.module!==null||c.target.scope==='module'&&c.target.module===null)
            problems.push(c.id+': inconsistent scope/target');
        const key=JSON.stringify([c.group,occurrence(c)]),groupScopes=scopes.get(key)??new Set<Scope>();
        groupScopes.add(c.target.scope);scopes.set(key,groupScopes);
        if(isReady(c)){
            if(!paths.isAbsolute(c.action.directory)||!c.action.command.trim())problems.push(c.id+': expected absolute directory and nonblank command');
            cardinality.set(key,(cardinality.get(key)??0)+1);
            if(c.singleton)requested.add(key);
        }
    }
    for(const [key,groupScopes] of scopes)if(groupScopes.size>1)problems.push('Mixed scopes for step: '+key);
    for(const [key,count] of cardinality)if(count>1&&requested.has(key))problems.push('Multiple runnable singleton instances: '+key);
    for(const [from,to,reasons] of expanded.edges)if(!reasons.size)problems.push('Empty dependency reasons: '+from+' -> '+to);
    return problems.length?errors(...problems):buildGraphWith(union,expanded.candidates.map(c=>[c.id,c]),expanded.edges);
}
export const generations=<N>(graph:LabelledGraph<string,N,Reasons>)=>topologicalSort(graphKeyTypeclass(graph),[...graph.nodes.keys()]);
export function wireSingletonBarriers(expanded:Expansion):Expansion {
    const earlier:string[]=[],barriers:string[]=[],edges=[...expanded.edges];
    // Preserve the original edge list (including invalid edges for validation)
    // but do not append a barrier reason that is already present.
    const existing=new Map<string,Set<string>>();
    for(const [from,to,reasons] of edges){
        const key=JSON.stringify([from,to]),labels=existing.get(key)??new Set<string>();
        for(const reason of reasons)labels.add(reason);
        existing.set(key,labels);
    }
    const add=(from:string,to:string,reason:string)=>{
        const key=JSON.stringify([from,to]),labels=existing.get(key)??new Set<string>();
        if(labels.has(reason))return;
        labels.add(reason);existing.set(key,labels);edges.push(edge(from,to,reason));
    };
    for(const c of [...expanded.candidates].sort(compareCandidates)){
        if(c.singleton)for(const prior of earlier)add(c.id,prior,'singleton:'+c.id);
        for(const barrier of barriers)add(c.id,barrier,'singleton:'+barrier);
        if(c.singleton)barriers.push(c.id);
        earlier.push(c.id);
    }
    return {...expanded,edges};
}
export function restrictExpansion(expanded:Expansion,selected:ReadonlySet<string>):ErrorsOr<Expansion>{
    return mapErrorsOr(buildGraphWith(union,expanded.candidates.map(c=>[c.id,c]),expanded.edges),graph=>{
        const seeds=expanded.candidates.filter(c=>c.target.scope==='module'?selected.has(c.target.module!):c.members.some(m=>selected.has(m))).map(c=>c.id);
        const keep=dependencyClosure(graph,seeds)!;
        return {candidates:expanded.candidates.filter(c=>keep.has(c.id)),edges:graphEdges(graph).filter(([a,b])=>keep.has(a)&&keep.has(b))};
    });
}
const validated=Symbol('validated execution plan');
export interface ExecutionPlan {
    readonly [validated]:true;
    readonly graph:ExecutionGraph;
    /** Internal execution DAG including non-command outcome barriers. */
    readonly schedule:ScheduleGraph;
    readonly skipped:readonly Candidate[];
    /** Effective exclusivity, distinct from an authored singleton request. */
    readonly singletons:ReadonlySet<string>;
    readonly generations:readonly (readonly string[])[];
}
/** Contract skipped vertices in prerequisite-first order, retaining every
 * surviving edge reason and skip provenance. Validate before contraction. */
export function normaliseExecutionPlan(paths:Pick<PathOperations,'isAbsolute'>,expanded:Expansion,reduce=true):ErrorsOr<ExecutionPlan>{
    return flatMapErrorsOr(candidateGraph(paths,wireSingletonBarriers(expanded)),graph=>
        flatMapErrorsOr(generations(graph),order=>{
            const frontier=new Map<string,Map<string,Reasons>>(),edges:CandidateEdge[]=[],ready:ReadyCandidate[]=[],skipped:Candidate[]=[];
            for(const id of order.flat()){
                const node=graph.nodes.get(id)!, deps=new Map<string,Reasons>();
                for(const [required,labels] of graph.outgoing.get(id)!)
                    for(const [target,prior] of frontier.get(required)!){
                        const combined=union(labels,prior);
                        deps.set(target,union(deps.get(target)??new Set(),combined));
                    }
                if(isReady(node)){
                    ready.push(node);
                    for(const [target,reasons] of deps)edges.push([id,target,reasons]);
                    frontier.set(id,new Map([[id,new Set()]]));
                }else{
                    skipped.push(node);
                    frontier.set(id,new Map([...deps].map(([target,reasons])=>[target,union(reasons,new Set(['via-skipped:'+id]))])));
                }
            }
            return flatMapErrorsOr(buildGraphWith(union,ready.map(c=>[c.id,c]),edges),g=>
                flatMapErrorsOr(aggregatePartitionOutcomes(g),schedule=>
                    flatMapErrorsOr(reduce?reduceAcyclicGraph(schedule):value(schedule),schedule=>
                        flatMapErrorsOr(generations(schedule),scheduleOrder=>
                            flatMapErrorsOr(reduce?reduceAcyclicGraph(g):value(g),final=>
                                mapErrorsOr(exclusiveVertices(schedule),exclusive=>({
                                    [validated]:true,graph:final,schedule,skipped,
                                    generations:scheduleOrder.map(batch=>batch.filter(id=>final.nodes.has(id))).filter(batch=>batch.length),
                                    singletons:new Set([...exclusive].filter(id=>final.nodes.has(id)))
                                })))))));
        }));
}
