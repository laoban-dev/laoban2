import type {ReleaseComparison,ReleaseCommit} from './releases/history';
import {releasePatchNumber} from './releases/history';
import {subject} from './delivery/commit-trailers';
import type {TaskOverviewRow} from './task-overview';

type Task=Pick<TaskOverviewRow,'id'|'title'|'closed'|'actions'>;
export type ActivityBoundary={kind:'unavailable'}|{kind:'recorded';head:string;tag:string|null;alternatives:readonly string[];complete:boolean};
type ActivityCommit={revision:string;subject:string;number?:number;attempt:number};
const patchCommit=(commit:ReleaseCommit):ActivityCommit=>{
    const number=releasePatchNumber(commit);
    return {revision:commit.revision,subject:commit.subject,attempt:commit.delivery!.attempt,...(number===undefined?{}:{number})};
};
const historyCommit=(commit:ReleaseCommit)=>commit.delivery?
    {...patchCommit(commit),taskId:commit.delivery.thread}:
    {revision:commit.revision,subject:commit.subject};

function groupedCommits(comparison:ReleaseComparison|undefined){
    const commits=new Map<string,ActivityCommit[]>();
    for(const commit of comparison?.commits??[]){
        if(!commit.delivery)continue;
        const id=commit.delivery.thread;
        if(!commits.has(id))commits.set(id,[]);
        commits.get(id)!.push(patchCommit(commit));
    }
    return commits;
}
const boundary=(comparison:ReleaseComparison|undefined):ActivityBoundary=>comparison?
    {kind:'recorded',head:comparison.head,tag:comparison.baseline?.tag??null,alternatives:comparison.baselineAlternatives.map(t=>t.tag),complete:comparison.complete}:
    {kind:'unavailable'};

/** Counts integrated delivery commits, not inbox items, attempts at receipt,
 * verification sessions or guessed patch numbers. The CLI release range and
 * task overview are the sources of truth for membership and outstanding work. */
export function taskActivityProjection(tasks:readonly Task[],comparison:ReleaseComparison|undefined){
    const commits=groupedCommits(comparison);
    const known=new Map(tasks.map(task=>[task.id,task]));
    const ids=new Set([...commits.keys(),...known.keys()]);
    const rows=[...ids].map(id=>{
        const task=known.get(id);
        const actions=(task?.actions??[]).map(a=>({...a,subject:a.message?subject(a.message):undefined}));
        const integrated=commits.get(id)??[];
        return {id,title:task?.title??id,closed:task?.closed??false,patchCount:comparison?integrated.length:null,commits:integrated,actions};
    });
    // Map insertion order is the shared release history's newest-first order.
    // Pending-only tasks precede idle tasks, even with zero integrated patches.
    return {boundary:boundary(comparison),history:(comparison?.commits??[]).map(historyCommit),rows:[...rows.filter(r=>r.commits.length),...rows.filter(r=>!r.commits.length&&r.actions.length),
        ...rows.filter(r=>!r.commits.length&&!r.actions.length).sort((a,b)=>a.id.localeCompare(b.id))]};
}
export type TaskActivityInspection=ReturnType<typeof taskActivityProjection>;
