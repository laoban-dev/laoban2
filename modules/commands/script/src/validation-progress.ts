import {isValue} from '@laoban/errors';
import {occurrence,runExecutionPlan} from '@laoban/script-runner';
import type {CommandVisitor,ExecutionPlan,ReadyCandidate,TerminalResult} from '@laoban/script-runner';
import type {Clock,Output} from '@laoban/observability';

interface Phase {
    readonly key:string;
    readonly name:string;
    readonly step:number;
    label:string;
    total:number;
    completed:number;
    start?:number;
    finish?:number;
}
const seconds=(ns:number)=> (ns/1e9).toFixed(2)+'s';

function phases(candidates:Iterable<ReadyCandidate>):Map<string,Phase>{
    const groups=new Map<string,Phase>();
    for(const candidate of candidates){
        const key=occurrence(candidate),existing=groups.get(key);
        if(existing){existing.total++;continue;}
        const name=candidate.path.at(-1)?.script??candidate.rootScript;
        groups.set(key,{key,name,step:candidate.step,label:name,total:1,completed:0});
    }
    const counts=new Map<string,number>(),labels=new Map<string,number>();
    for(const phase of groups.values())counts.set(phase.name,(counts.get(phase.name)??0)+1);
    for(const phase of groups.values()){
        const label=counts.get(phase.name)===1?phase.name:phase.name+' (step '+phase.step+')';
        const ordinal=(labels.get(label)??0)+1;
        labels.set(label,ordinal);
        phase.label=ordinal===1?label:label+' #'+ordinal;
    }
    return groups;
}

/** Console timing only: one span per logical occurrence, not a sum of
 * concurrent command durations. No changes to the scheduler or its results. */
export async function runWithValidationProgress(plan:ExecutionPlan,visit:CommandVisitor,workers:number,clock:Pick<Clock,'monotonicNanoseconds'>,output:Output,inline=true){
    const groups=phases(plan.graph.nodes.values());
    const now=()=>clock.monotonicNanoseconds();
    const started=now();
    // Append only while this phase owns the unfinished console line.
    let open:Phase|undefined;
    const prefix=(at:number)=>'  '+seconds(at-started).padStart(7)+' ';
    const closeLine=()=>{
        if(open){output('\n');open=undefined;}
    };
    const announceFinish=(phase:Phase,suffix='')=>{
        if(phase.start===undefined||phase.finish===undefined)return;
        const duration=seconds(phase.finish-phase.start)+suffix+'\n';
        if(open===phase){
            output(' '+duration);
            open=undefined;
        }else{
            closeLine();
            output(prefix(now())+phase.label+': '+duration);
        }
    };
    const timed:CommandVisitor=async(candidate,signal,task)=>{
        const phase=groups.get(occurrence(candidate))!;
        if(phase.start===undefined){
            phase.start=now();
            closeLine();
            output(prefix(phase.start)+phase.label+'…'+(inline?'':'\n'));
            if(inline)open=phase;
        }
        try{return await visit(candidate,signal,task);}
        finally{
            phase.finish=now();
            phase.completed++;
            if(phase.completed===phase.total)announceFinish(phase);
        }
    };
    const finish=(results:readonly TerminalResult[]|undefined)=>{
        const elapsed=now()-started;
        const blocked=new Map<string,number>();
        for(const result of results??[]){
            if(result.kind!=='blocked')continue;
            const candidate=plan.graph.nodes.get(result.id);
            if(candidate){
                const key=occurrence(candidate);
                blocked.set(key,(blocked.get(key)??0)+1);
            }
        }
        // Blocked commands are never visited. Close partially executed phases
        // at their actual last completion, not at the end of unrelated work.
        for(const phase of groups.values()){
            if(phase.completed===phase.total||phase.start===undefined)continue;
            const count=blocked.get(phase.key)??0;
            announceFinish(phase,count===phase.total-phase.completed?' ('+count+' blocked)':' (incomplete)');
        }
        closeLine();
        output('Execution elapsed: '+seconds(elapsed)+'\n');
    };
    let results:readonly TerminalResult[]|undefined;
    try{
        const result=await runExecutionPlan(plan,timed,workers);
        if(isValue(result))results=result.value.results;
        return result;
    }finally{finish(results);}
}
