import type {Step} from '@laoban/script-config';
import type {InvocationIntent} from './intent';
import type {CompositionOptions,Group,WorkspacePartitionDecision} from './composition-model';
import {validationMembers} from './composition-selection';
import {partitionByProfile,profileDurationKey} from './profile-partition';

export function profilePartitions(group:Group,step:Step,options:Pick<CompositionOptions,'profileDurations'|'impactedModules'>,intent:InvocationIntent):WorkspacePartitionDecision{
    const policy=step.policy.profilePartition,durations=options.profileDurations;
    if(!policy||!durations)return {kind:'unchanged'};
    const validation=validationMembers(group,options,intent);
    const partitions=partitionByProfile(validation,m=>durations.get(profileDurationKey(m.name,group.name,step.id)),policy,group.members);
    return partitions.length<=1?{kind:'unchanged'}:{kind:'split',groups:partitions};
}
