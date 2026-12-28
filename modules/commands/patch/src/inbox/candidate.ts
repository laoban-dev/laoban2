import type {ChangeManifest} from '../delivery/manifest';
import type {Package} from '../delivery/package';

export type ThreeWayPatch = {readonly alreadyPresent?:readonly string[]} & (
    | {readonly kind:'merged';readonly patch:Uint8Array;readonly tree:string}
    | {readonly kind:'unchanged'}
    | {readonly kind:'failed';readonly problem:string;readonly conflicts:readonly string[]});
export interface GitEntry {readonly revision:string;readonly message:string}
export type DeliveryBlocker={readonly kind:'dirty-workspace';readonly changes:readonly string[]}|{readonly kind:'pending-delivery'};
export type Candidate={readonly path:string;readonly state:'new'|'conflict'|'committed'|'applied'|'wrong-project'|'blocked'|'present'|'invalid'|'superseded'|'closed-thread'|'already-applied'|'likely-applied'|'ignored';readonly blocker?:DeliveryBlocker;readonly rebaseRequested?:string;readonly subject?:string;readonly matchedCommit?:{readonly revision:string;readonly subject:string;readonly evidence:'delivery-id'|'patch-id'|'subject'|'supersedes'};readonly threadState?:'active'|'unknown'|'closed';readonly manifest?:ChangeManifest;readonly reason?:string;readonly pkg?:Package;readonly merged?:Extract<ThreeWayPatch,{kind:'merged'}>;readonly conflicts?:readonly string[];readonly alreadyPresent?:readonly string[]};
