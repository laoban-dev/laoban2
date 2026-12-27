import {isErrors,errors,value} from '@laoban/errors';
import type {ErrorsOr} from '@laoban/errors';
import type {ExecutionResult} from '@laoban/execution';
import {runDag,validWorkerCount} from '@laoban/scheduler';
import type {TaskContext,DependencyDisposition} from '@laoban/scheduler';
import {compareCandidates} from './plan';
import type {ExecutionPlan,ReadyCandidate} from './plan';

export type CommandVisitor=(candidate:ReadyCandidate,signal:AbortSignal,context:TaskContext)=>Promise<ErrorsOr<ExecutionResult>>;
type CompletedResult={readonly id:string;readonly kind:'success'|'failed';readonly outcome:ErrorsOr<ExecutionResult>};
export type TerminalResult = CompletedResult|{readonly id:string;readonly kind:'blocked';readonly prerequisites:readonly string[]};
export const commandFailed=(outcome:ErrorsOr<ExecutionResult>)=>isErrors(outcome)||outcome.value.kind==='exited'&&outcome.value.code!==0;
export interface RunResult {readonly results:readonly TerminalResult[];readonly skipped:number;readonly succeeded:boolean}
/** Classify command outcomes at the domain boundary. The generic scheduler
 * has no knowledge of exit codes, guards, singleton or selection policies. */
export async function runExecutionPlan(plan:ExecutionPlan,visit:CommandVisitor,workers=1,signal?:AbortSignal):Promise<ErrorsOr<RunResult>>{
    if(!validWorkerCount(workers))return errors('Worker count must be a positive safe integer');
    const compare=(a:string,b:string)=>compareCandidates(plan.graph.nodes.get(a)!,plan.graph.nodes.get(b)!);
    const representative=(id:string)=>{
        const node=plan.schedule.nodes.get(id)!;
        return node.kind==='command'?id:node.partitions[0]!;
    };
    const scheduleCompare=(a:string,b:string)=>compare(representative(a),representative(b))||(a<b?-1:a>b?1:0);
    const failedCommands=new Set<string>();
    const dispositions=new Map<string,DependencyDisposition>();
    const terminal=await runDag(plan.schedule,{workers,compare:scheduleCompare,...(signal?{signal}:{})},async(id,node,abort,context)=>{
        if(node.kind==='aggregateOutcome'){
            // Every partition has reached its actual terminal outcome. Apply
            // the original hard-failure policy once, without another visit.
            const failed=node.partitions.filter(partition=>failedCommands.has(partition));
            const disposition=failed.some(partition=>plan.graph.nodes.get(partition)!.action.stopOnError)?'block':'release';
            dispositions.set(id,disposition);
            const result:CompletedResult=failed.length
                ?{id,kind:'failed',outcome:errors('Partition failed')}
                :{id,kind:'success',outcome:value({kind:'completed'})};
            return {result,disposition};
        }
        const candidate=node.candidate;
        const outcome=await visit(candidate,abort,context);
        const failed=commandFailed(outcome);
        if(failed)failedCommands.add(id);
        const disposition=failed&&candidate.action.stopOnError&&!node.continueOnFail?'block':'release';
        dispositions.set(id,disposition);
        const result:CompletedResult={id,kind:failed?'failed':'success',outcome};
        return {result,disposition};
    });
    // Present only physical commands, in stable plan order. A barrier has no
    // independent failure, report, warning or command count of its own.
    const blocking=(id:string):readonly string[]=>{
        const state=terminal.get(id)!;
        if(state.kind!=='blocked'&&dispositions.get(id)!=='block')return [];
        const node=plan.schedule.nodes.get(id)!;
        if(node.kind==='command')return [id];
        return node.partitions.filter(partition=>terminal.get(partition)!.kind==='blocked'||
            failedCommands.has(partition)&&plan.graph.nodes.get(partition)!.action.stopOnError);
    };
    const warnings:string[]=[],results:TerminalResult[]=[];
    for(const generation of plan.generations)for(const id of [...generation].sort(compare)){
        const state=terminal.get(id)!;
        if(state.kind==='blocked'){
            const prerequisites=[...new Set([...plan.schedule.outgoing.get(id)!.keys()].flatMap(blocking))];
            results.push({id,kind:'blocked',prerequisites});
        }else{
            warnings.push(...state.result.outcome.warnings??[]);results.push(state.result);
        }
    }
    return {value:{results,skipped:plan.skipped.length,succeeded:results.every(r=>r.kind==='success')},...(warnings.length?{warnings}:{})};
}
