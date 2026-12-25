import {errors,value,isErrors,flattenArrayOfErrorsOr,mapErrorsOr} from '@laoban/errors';
import type {ErrorsOr} from '@laoban/errors';
import type {ExecutionRequest} from '@laoban/execution';
import type {Step} from '@laoban/script-config';
import type {InvocationIntent} from './intent';
import type {CompositionOptions,Group,ScriptMember,WorkspacePartitionDecision} from './composition-model';
import {validationMembers} from './composition-selection';
import {partitionByProfile,profileDurationKey} from './profile-partition';

export function profilePartitions(group:Group,step:Step,options:Pick<CompositionOptions,'profileDurations'|'impactedModules'>,intent:InvocationIntent):WorkspacePartitionDecision{
    const policy=step.policy.profilePartition,durations=options.profileDurations;
    if(!policy||!durations)return {kind:'unchanged'};
    const validation=validationMembers(group,options,intent);
    const partitions=partitionByProfile(validation,m=>durations.get(profileDurationKey(m.name,group.name,step.id)),policy,group.members);
    return partitions.length<=1?{kind:'unchanged'}:{kind:'split',groups:partitions};
}

/** Refine (never merge) profile groups using the executor's capacity decision.
 * Test the entire rendered command, not a count or approximation of its arguments.
 * Stable bisection does not assume a particular command syntax or monotonic size.
 * Retain every member's frontier, including unaffected members in make mode. */
export function capacityPartitions(group:Group,profile:WorkspacePartitionDecision,
    options:Pick<CompositionOptions,'commandCapacity'|'impactedModules'>,intent:InvocationIntent,
    executor:string,preview:(group:Group)=>ErrorsOr<ExecutionRequest|undefined>):ErrorsOr<WorkspacePartitionDecision>{
    if(intent.linksOrder)return errors('commandPartition does not yet support linksOrder');
    function refine(members:readonly ScriptMember[],parentReady:boolean):ErrorsOr<readonly (readonly ScriptMember[])[]>{
        const child={...group,members},rendered=preview(child);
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
        return refined.length===groups.length?profile:{kind:'split',groups:refined};
    });
}
