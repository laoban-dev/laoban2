import {compareCandidates} from '@laoban/script-runner';
import type {Candidate,CandidateGraph,ExecutionPlan,ReadyCandidate,InvocationIntent} from '@laoban/script-runner';
import {graphEdges} from '@laoban/graph';
import type {ModuleImpact,OwnedModule,ProjectIdentity} from '@laoban/module-discovery';
import type {Session,SessionLogPaths} from '@laoban/session';
import {dryRunLines,commandText} from './dry-run';

type ShowCandidate=(candidate:Candidate)=>string;
type PlanOptions={readonly json?:boolean;readonly plan?:string;readonly dryRun?:boolean;readonly full?:boolean;readonly generationalPlan?:boolean};
type PlanSelection={readonly options:InvocationIntent;readonly impact:ModuleImpact};
type PlanEdge={readonly from:string;readonly to:string;readonly reasons:readonly string[]};

export const showCandidate=(displayDirectory:(path:string)=>string):ShowCandidate=>candidate=>
    candidate.action.kind==='ready'?displayDirectory(candidate.action.directory)+'> '+commandText(candidate.action)
        :candidate.id+' [skipped: '+candidate.action.reason+']';

const describeEdges=(graph:CandidateGraph):PlanEdge[]=>
    graphEdges(graph).map(([from,to,reasons])=>({from,to,reasons:[...reasons]}));

const graphText=(nodes:readonly Candidate[],edges:readonly PlanEdge[],show:ShowCandidate):string=>
    nodes.map(n=>n.id+' '+show(n)).concat(edges.map(e=>e.from+' depends on '+e.to+' ('+e.reasons.join(', ')+')')).join('\n')+'\n';

export function expandedPlanText(graph:CandidateGraph,selection:PlanSelection,json:boolean|undefined,show:ShowCandidate):string{
    const nodes=[...graph.nodes.values()].sort(compareCandidates),edges=describeEdges(graph);
    return json?JSON.stringify({...selection,nodes,edges})+'\n':graphText(nodes,edges,show);
}

export const orderedBatches=(plan:ExecutionPlan):ReadyCandidate[][]=>
    plan.generations.map(batch=>batch.map(id=>plan.graph.nodes.get(id)!).sort(compareCandidates));

export const instanceLogPath=(logPaths:SessionLogPaths,members:readonly OwnedModule[],fallback:ProjectIdentity)=>(n:Candidate):string=>
    logPaths.instanceLogPath(n.id,n.target.module,members.find(m=>n.target.module===null?n.members.includes(m.module.name):m.module.name===n.target.module)?.project.name??fallback.name,
        {script:n.path.at(-1)?.script??n.rootScript,step:n.step,group:n.group});

export function planDocumentFactory(plan:ExecutionPlan,batches:readonly (readonly ReadyCandidate[])[],selection:PlanSelection,
    baseLogPath:(n:Candidate)=>string,logPaths:SessionLogPaths){
    return (session?:Session)=>({...selection,nodes:batches.flat().map(n=>({...n,logPath:session?logPaths.sessionLogPath(session,baseLogPath(n)):baseLogPath(n)})),
        edges:describeEdges(plan.graph),skipped:plan.skipped,singletons:[...plan.singletons].sort(),generations:batches.map(batch=>batch.map(n=>n.id))});
}
type PlanDocument=ReturnType<ReturnType<typeof planDocumentFactory>>;

const generationLines=(batch:readonly ReadyCandidate[],i:number,options:PlanOptions,show:ShowCandidate):string[]=>[
    ...(options.generationalPlan?['Generation '+(i+1)+'\n']:[]),
    ...(options.dryRun&&!options.full?dryRunLines(batch,show):batch.map(show)).map(line=>line+'\n')
];

/** Return the original output chunks, not one combined write. */
export function previewPlanLines(document:PlanDocument,batches:readonly (readonly ReadyCandidate[])[],options:PlanOptions,show:ShowCandidate):string[]{
    if(options.json)return [JSON.stringify(document)+'\n'];
    if(options.plan)return [graphText(batches.flat(),document.edges,show)];
    return batches.flatMap((batch,i)=>generationLines(batch,i,options,show));
}
