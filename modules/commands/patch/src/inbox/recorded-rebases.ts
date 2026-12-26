import type {RebaseEvidence} from '../attention';
import type {ChangeManifest} from '../delivery/manifest';
import {sameLogicalChange} from '../delivery/manifest';
import type {Candidate} from './candidate';

/** A recorded archive is an intake decision, not new Git applicability evidence. */
export function requestedRebase(rebases:readonly RebaseEvidence[],manifest:ChangeManifest){
    return rebases.find(r=>r.archive&&sameLogicalChange(r.manifest,manifest)&&r.manifest.change.attempt===manifest.change.attempt);
}
export function annotateRequestedRebases(rows:readonly Candidate[],rebases:readonly RebaseEvidence[]):Candidate[]{
    return rows.map(row=>{
        const previous=row.manifest&&requestedRebase(rebases,row.manifest);
        return previous&&['new','conflict'].includes(row.state)?{...row,rebaseRequested:previous.session}:row;
    });
}
export const rebaseRequestMessage=(session:string)=>'  Use task resolve; awaiting a newer attempt ('+session+')\n';
