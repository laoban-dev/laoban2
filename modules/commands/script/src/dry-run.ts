import {occurrence} from '@laoban/script-runner';
import type {ReadyCandidate} from '@laoban/script-runner';

export function commandText(action:Pick<ReadyCandidate['action'],'executor'|'command'>):string{
    return (action.executor==='shell'?'':action.executor+':')+action.command;
}

/** Compress adjacent repetitions within one already ordered generation.
 * Do not merge different script occurrences, execution groups, executors,
 * workspace commands, or repeated targets. Never mutate the execution plan. */
export function dryRunLines(batch:readonly ReadyCandidate[],show:(candidate:ReadyCandidate)=>string):string[]{
    const lines:string[]=[];
    for(let start=0;start<batch.length;){
        const first=batch[start]!;
        const modules=new Set([first.target.module]);
        let end=start+1;
        if(first.target.scope==='module'&&!first.singleton){
            const key=occurrence(first);
            while(end<batch.length){
                const next=batch[end]!;
                if(next.target.scope!=='module'||next.singleton||modules.has(next.target.module)||
                    next.group!==first.group||occurrence(next)!==key||
                    next.action.executor!==first.action.executor||next.action.command!==first.action.command)break;
                modules.add(next.target.module);
                end++;
            }
        }
        lines.push(end-start===1?show(first):`${end-start} modules> ${commandText(first.action)}`);
        start=end;
    }
    return lines;
}
