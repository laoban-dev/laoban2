import {errors,value,isErrors,flattenArrayOfErrorsOr,mapErrorsOr} from '@laoban/errors';
import type {ErrorsOr} from '@laoban/errors';
import type {ExecutionRequest} from '@laoban/execution';
import {graphKeyTypeclass,reverseGraph} from '@laoban/graph';
import {topologicalSort} from '@laoban/topological-sort';
import type {Step,LinksOrder} from '@laoban/script-config';
import type {InvocationIntent} from './intent';
import type {CompositionOptions,Group,ScriptMember,WorkspacePartitionDecision} from './composition-model';
import {validationMembers} from './composition-selection';
import {partitionGroup} from './composition-model';
import {profilePartitionPlan,profileDurationKey} from './profile-partition';

export function profilePartitions(group:Group,step:Step,options:Pick<CompositionOptions,'profileDurations'|'impactedModules'>,intent:InvocationIntent):WorkspacePartitionDecision{
    const policy=step.policy.profilePartition,durations=options.profileDurations;
    if(!policy||!durations)return {kind:'unchanged'};
    const validation=validationMembers(group,options,intent);
    const partitions=profilePartitionPlan(validation,m=>durations.get(profileDurationKey(m.name,group.name,step.id)),policy,group.members);
    return partitions.groups.length<=1?{kind:'unchanged'}:{kind:'split',groups:partitions.groups,isolatedModules:partitions.isolated.map(m=>m.name)};
}

/** Ordered batches contain only mutually independent members. Global dependency
 * depths (including transparent modules) prevent cycles in the quotient graph,
 * even when compatible groups or profile groups interleave. Do not add barriers
 * between layers: the ordinary link wiring supplies only actual prerequisites. */
export function dependencyPartitions(group:Group,profile:WorkspacePartitionDecision,order:Exclude<LinksOrder,false>,
    options:Pick<CompositionOptions,'moduleGraph'|'impactedModules'>,intent:InvocationIntent):ErrorsOr<WorkspacePartitionDecision>{
    const validation=validationMembers(group,options,intent),active=new Set(validation.map(m=>m.name));
    const graph=options.moduleGraph?.()??errors('Module graph is required for ordered workspace partitions');
    if(isErrors(graph))return graph;
    const oriented=order==='reverse'?reverseGraph(graph.value):graph.value;
    const missing=validation.filter(m=>!oriented.nodes.has(m.name));
    if(missing.length)return errors('Unknown module in links ordering: '+missing.map(m=>m.name).join(', '));
    return mapErrorsOr(topologicalSort(graphKeyTypeclass(oriented),validation.map(m=>m.name)),levels=>{
        const rank=new Map(levels.flatMap((names,i)=>names.map(n=>[n,i] as const)));
        const groups=profile.kind==='unchanged'?[group.members]:profile.groups;
        const split=groups.flatMap(members=>{
            const byRank=new Map<number,ScriptMember[]>();
            for(const member of members){
                if(!active.has(member.name))continue;
                const r=rank.get(member.name)!;
                const bucket=byRank.get(r)??[];bucket.push(member);byRank.set(r,bucket);
            }
            return [...byRank].sort(([a],[b])=>a-b).map(([,members])=>members);
        });
        const unchanged=split.length===groups.length&&split.every((members,i)=>members.length===groups[i]!.length);
        return unchanged?profile:{...profile,kind:'split',groups:split};
    });
}

/** Refine (never merge) profile groups using the executor's capacity decision.
 * Test the entire rendered command, not a count or approximation of its arguments.
 * Stable bisection does not assume a particular command syntax or monotonic size.
 * Retain every member's frontier, including unaffected members in make mode. */
export function capacityPartitions(group:Group,profile:WorkspacePartitionDecision,
    options:Pick<CompositionOptions,'commandCapacity'|'impactedModules'>,intent:InvocationIntent,
    executor:string,preview:(group:Group)=>ErrorsOr<ExecutionRequest|undefined>):ErrorsOr<WorkspacePartitionDecision>{
    function refine(members:readonly ScriptMember[],parentReady:boolean):ErrorsOr<readonly (readonly ScriptMember[])[]>{
        const child=partitionGroup(group,profile,members),rendered=preview(child);
        if(isErrors(rendered))return rendered;
        if(rendered.value===undefined){
            if(parentReady&&validationMembers(child,options,intent).length)
                return errors('commandPartition changed step eligibility for '+members.map(m=>m.name).join(', '));
            return value([members]);
        }
        const capacity=options.commandCapacity;
        if(!capacity)return errors('Command capacity port is unavailable');
        const fits=capacity(executor,rendered.value);
        if(isErrors(fits))return fits;
        if(fits.value)return value([members]);
        if(members.length<=1)return errors('Rendered command exceeds executor capacity for '+members.map(m=>m.name).join(', '));
        const middle=Math.ceil(members.length/2);
        return mapErrorsOr(flattenArrayOfErrorsOr([refine(members.slice(0,middle),true),refine(members.slice(middle),true)]),parts=>parts.flat());
    }
    const groups=profile.kind==='unchanged'?[group.members]:profile.groups;
    return mapErrorsOr(flattenArrayOfErrorsOr(groups.map(members=>refine(members,false))),parts=>{
        const refined=parts.flat();
        return refined.length===groups.length?profile:{...profile,kind:'split',groups:refined};
    });
}
