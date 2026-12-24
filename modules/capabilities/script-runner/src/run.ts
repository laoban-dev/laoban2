import {isErrors,errors} from 'laoban-errors';
import type {ErrorsOr} from 'laoban-errors';
import type {ExecutionResult} from 'laoban-execution';
import {runDag,validWorkerCount} from 'laoban-scheduler';
import type {TaskContext} from 'laoban-scheduler';
import {compareCandidates} from './plan.js';
import type {ExecutionPlan,ReadyCandidate} from './plan.js';

export type CommandVisitor=(candidate:ReadyCandidate,signal:AbortSignal,context:TaskContext)=>Promise<ErrorsOr<ExecutionResult>>;
type CompletedResult={readonly id:string;readonly kind:'success'|'failed';readonly outcome:ErrorsOr<ExecutionResult>};
export type TerminalResult = CompletedResult|{readonly id:string;readonly kind:'blocked';readonly prerequisites:readonly string[]};
export interface RunResult {readonly results:readonly TerminalResult[];readonly skipped:number;readonly succeeded:boolean}
/** Classify command outcomes at the domain boundary. The generic scheduler
 * has no knowledge of exit codes, guards, singleton or selection policies. */
export async function runExecutionPlan(plan:ExecutionPlan,visit:CommandVisitor,workers=1,signal?:AbortSignal):Promise<ErrorsOr<RunResult>>{
    if(!validWorkerCount(workers))return errors('Worker count must be a positive safe integer');
    const compare=(a:string,b:string)=>compareCandidates(plan.graph.nodes.get(a)!,plan.graph.nodes.get(b)!);
    const terminal=await runDag(plan.graph,{workers,compare,...(signal?{signal}:{})},async(id,candidate,abort,context)=>{
        const outcome=await visit(candidate,abort,context);
        const failed=isErrors(outcome)||outcome.value.kind==='exited'&&outcome.value.code!==0;
        const result:CompletedResult={id,kind:failed?'failed':'success',outcome};
        return {result,disposition:failed&&candidate.action.stopOnError?'block':'release'};
    });
    // Present outcomes in stable plan order, not nondeterministic finish order.
    // These generations are for reporting only, never execution.
    const warnings:string[]=[],results:TerminalResult[]=[];
    for(const generation of plan.generations)for(const id of [...generation].sort(compare)){
        const state=terminal.get(id)!;
        if(state.kind==='blocked'){
            const prerequisites=[...plan.graph.outgoing.get(id)!.keys()].filter(key=>{
                const p=terminal.get(key)!;
                return p.kind==='blocked'||p.result.kind==='failed'&&plan.graph.nodes.get(key)!.action.stopOnError;
            });
            results.push({id,kind:'blocked',prerequisites});
        }else{
            warnings.push(...state.result.outcome.warnings??[]);results.push(state.result);
        }
    }
    return {value:{results,skipped:plan.skipped.length,succeeded:results.every(r=>r.kind==='success')},...(warnings.length?{warnings}:{})};
}
