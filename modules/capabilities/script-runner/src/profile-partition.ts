import type {ProfilePartition} from '@laoban/script-config';

export const profileDurationKey=(module:string,script:string,step:number)=>JSON.stringify([module,script,step]);

/** Split one compatible, already selected group. Unknown timings are fast;
 * an outlier needs both relative and absolute evidence. Keep one group if
 * the evidence is insufficient. The caller determines execution concurrency. */
export function profilePartitionPlan<T>(members:readonly T[],duration:(member:T)=>number|undefined,policy:ProfilePartition,baseline:readonly T[]=members):{groups:readonly (readonly T[])[];isolated:readonly T[]}{
    const maxSlowRunners=policy.maxSlowRunners??2;
    if(maxSlowRunners===0)return {groups:[members],isolated:[]};
    const measured=members.map(member=>({member,ms:duration(member)}));
    const valid=(ms:number|undefined):ms is number=>ms!==undefined&&Number.isFinite(ms)&&ms>=0;
    const known=baseline.map(duration).filter(valid).sort((a,b)=>a-b);
    if(known.length<2)return {groups:[members],isolated:[]};
    // Use the lower median as the reference: averaging the middle pair
    // lets one slow module inflate the threshold when only two are known.
    const median=known[Math.floor((known.length-1)/2)]!;
    // Isolate only the longest-running jobs (stable ties). All remaining members
    // share the normal group, including outliers beyond the configured limit.
    const slow=measured.filter(({ms})=>valid(ms)&&ms>=policy.minimumMs&&ms>median*policy.slowFactor)
        .sort((a,b)=>b.ms!-a.ms!).slice(0,maxSlowRunners);
    if(!slow.length)return {groups:[members],isolated:[]};
    const slowSet=new Set(slow.map(x=>x.member)),remaining=members.filter(m=>!slowSet.has(m));
    return {groups:[...slow.map(({member})=>[member]),...(remaining.length?[remaining]:[])],isolated:slow.map(({member})=>member)};
}

export function partitionByProfile<T>(members:readonly T[],duration:(member:T)=>number|undefined,policy:ProfilePartition,baseline:readonly T[]=members):readonly (readonly T[])[]{
    return profilePartitionPlan(members,duration,policy,baseline).groups;
}
