import {isErrors} from 'laoban-errors';
import type {ErrorsOr} from 'laoban-errors';
import type {ExecutionResult} from 'laoban-execution';
import {compareCandidates} from './plan.js';
import type {ExecutionPlan,ReadyCandidate} from './plan.js';

export type CommandVisitor=(candidate:ReadyCandidate)=>Promise<ErrorsOr<ExecutionResult>>;
export type TerminalResult =
    {readonly id:string;readonly kind:'success'|'failed';readonly outcome:ErrorsOr<ExecutionResult>}
    |{readonly id:string;readonly kind:'blocked';readonly prerequisites:readonly string[]};
export interface RunResult {readonly results:readonly TerminalResult[];readonly skipped:number;readonly succeeded:boolean}
/** Single-worker graph interpreter. No guards, template rendering, repository
 * selection or process state. Hard failure blocks descendants; soft failure
 * still counts as failure but releases its dependants. */
export async function runExecutionPlan(plan:ExecutionPlan,visit:CommandVisitor):Promise<ErrorsOr<RunResult>>{
    const blocked=new Set<string>(),results:TerminalResult[]=[],warnings:string[]=[];
    for(const generation of plan.generations){
        for(const id of [...generation].sort((a,b)=>compareCandidates(plan.graph.nodes.get(a)!,plan.graph.nodes.get(b)!))){
            const candidate=plan.graph.nodes.get(id)!;
            const prerequisites=[...plan.graph.outgoing.get(id)!.keys()].filter(key=>blocked.has(key));
            if(prerequisites.length){blocked.add(id);results.push({id,kind:'blocked',prerequisites});continue;}
            const outcome=await visit(candidate);
            warnings.push(...outcome.warnings??[]);
            const failed=isErrors(outcome)||outcome.value.kind==='exited'&&outcome.value.code!==0;
            if(failed&&candidate.action.stopOnError)blocked.add(id);
            results.push({id,kind:failed?'failed':'success',outcome});
        }
    }
    return {value:{results,skipped:plan.skipped.length,succeeded:results.every(r=>r.kind==='success')},...(warnings.length?{warnings}:{})};
}
