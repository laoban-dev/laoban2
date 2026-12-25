import type {ProfilePartition} from '@laoban/script-config';

export const profileDurationKey=(module:string,script:string,step:number)=>JSON.stringify([module,script,step]);

/** Split one compatible, already selected group. Unknown timings are fast;
 * an outlier needs both relative and absolute evidence. Keep one group if
 * the evidence is insufficient. The caller determines execution concurrency. */
export function partitionByProfile<T>(members:readonly T[],duration:(member:T)=>number|undefined,policy:ProfilePartition,baseline:readonly T[]=members):readonly (readonly T[])[]{
    const measured=members.map(member=>({member,ms:duration(member)}));
    const valid=(ms:number|undefined):ms is number=>ms!==undefined&&Number.isFinite(ms)&&ms>=0;
    const known=baseline.map(duration).filter(valid).sort((a,b)=>a-b);
    if(known.length<2)return [members];
    // Use the lower median as the reference: averaging the middle pair
    // lets one slow module inflate the threshold when only two are known.
    const median=known[Math.floor((known.length-1)/2)]!;
    const slow=measured.filter(({ms})=>valid(ms)&&ms>=policy.minimumMs&&ms>median*policy.slowFactor);
    if(!slow.length)return [members];
    const slowSet=new Set(slow.map(x=>x.member)),fast=members.filter(m=>!slowSet.has(m));
    // Long-running jobs first, stable ties. Fast members form exactly one group.
    return [...slow.sort((a,b)=>b.ms!-a.ms!).map(({member})=>[member]),...(fast.length?[fast]:[])];
}
