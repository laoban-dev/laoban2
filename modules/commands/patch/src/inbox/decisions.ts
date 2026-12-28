import {containsChange,containsSupersession,subject} from '../delivery/commit-trailers';
import {logicalKey,sameLogicalChange} from '../delivery/manifest';
import type {ChangeManifest} from '../delivery/manifest';
import type {Discovered} from './discovery';
import type {Candidate,GitEntry,ThreeWayPatch} from './candidate';

export function matchHistory(base:Omit<Candidate,'state'> & {manifest:ChangeManifest},entries:readonly GitEntry[]):Candidate|undefined {
    const m=base.manifest;
    const integrated=entries.find(entry=>containsChange([entry.message],m));
    if(integrated)return {...base,state:'committed' as const,matchedCommit:{revision:integrated.revision,subject:subject(integrated.message),evidence:'delivery-id' as const}};
    const replacement=entries.find(entry=>containsSupersession([entry.message],m));
    if(replacement)return {...base,state:'superseded' as const,reason:'Superseded by an integrated delivery',matchedCommit:{revision:replacement.revision,subject:subject(replacement.message),evidence:'supersedes' as const}};
    return undefined;
}

const normalSubject=(text:string)=>subject(text).toLowerCase().replace(/^[a-z]+(?:\([^)]*\))?!?:\s*/, '').replace(/\s+/g,' ').trim();
const hasDeliveryTrailers=(text:string)=>/^Development-Thread:/im.test(text)||/^Change-Id:/im.test(text);
export function matchLegacySubject(message:string,recent:readonly GitEntry[]):GitEntry|undefined {
    const intendedSubject=normalSubject(message);
    const named=recent.filter(entry=>intendedSubject&&!hasDeliveryTrailers(entry.message)&&normalSubject(entry.message)===intendedSubject);
    return named.length===1?named[0]:undefined;
}

export function mergeCandidate(delivery:Omit<Candidate,'state'>,merged:ThreeWayPatch,problem:string):Candidate {
    const evidence=merged.alreadyPresent?.length?{alreadyPresent:merged.alreadyPresent}:{};
    if(merged.kind==='merged')return {...delivery,...evidence,state:'new',merged,reason:'Concurrent changes can be merged automatically'};
    if(merged.kind==='unchanged')return {...delivery,...evidence,state:'present',reason:'Three-way merge produces no change'};
    return {...delivery,...evidence,state:'conflict',conflicts:merged.conflicts,reason:(merged.alreadyPresent?.length?'':problem+'\n')+'Three-way merge: '+merged.problem+
                    (merged.alreadyPresent?.length?'\nAlready present (not conflicts): '+merged.alreadyPresent.join(', '):'')};
}

export function preferLatestAttempts(candidates:readonly Candidate[]):Candidate[] {
    // A rebase supersedes earlier attempts, but never choose between two
    // different packages with the same highest attempt automatically.
    return candidates.map(c=>c.manifest&&['new','conflict'].includes(c.state)&&candidates.some(other=>
        other.manifest&&sameLogicalChange(c.manifest!,other.manifest)&&other.manifest.change.attempt>c.manifest!.change.attempt&&['new','conflict','present','already-applied','likely-applied','ignored'].includes(other.state))
        ?{...c,state:'superseded'}:c);
}
export function relevant(rows:readonly Candidate[],o:{file?:string;all?:boolean}){
    return o.file||o.all?rows:rows.filter(r=>!['committed','wrong-project','superseded','ignored'].includes(r.state));
}

export function eligibleDeliveries(rows:readonly Candidate[]):Candidate[]{
    return rows.filter(r=>r.state==='new'||r.state==='conflict');
}
/** Intake has three non-integrating outcomes: proven historical work, a
 * diagnosis requiring inspection, or a blocker. Visibility is not eligibility. */
const attentionRequired=(row:Candidate)=>['present','likely-applied','closed-thread'].includes(row.state);
const historicalReceive=(row:Candidate)=>['committed','superseded','already-applied','ignored','wrong-project'].includes(row.state);
export type ReceiveDecision=
    | {kind:'receive';eligible:readonly Candidate[];notices:readonly Candidate[]}
    | {kind:'skip';notices:readonly Candidate[]}
    | {kind:'attention';notices:readonly Candidate[]}
    | {kind:'failure';notices:readonly Candidate[]};
export function decideReceive(rows:readonly Candidate[],o:{file?:string;full?:boolean}):ReceiveDecision{
    const eligible=eligibleDeliveries(rows);
    const notices=rows.filter(row=>!historicalReceive(row)||o.full||o.file);
    if(eligible.length)return {kind:'receive',eligible,notices:notices.filter(row=>historicalReceive(row)||row.state==='likely-applied')};
    if(rows.some(row=>!historicalReceive(row)&&!attentionRequired(row)))return {kind:'failure',notices};
    // Invalid scan results may also represent a Git inspection failure.
    // Discovery-only malformed downloads are handled separately by batch intake.
    // An explicitly selected closed or foreign package cannot fulfil the request.
    if(o.file&&(!rows.some(row=>row.state!=='wrong-project')||rows.some(row=>row.state==='closed-thread')))return {kind:'failure',notices};
    if(rows.some(attentionRequired))return {kind:'attention',notices};
    return {kind:'skip',notices};
}

export function selectDelivery(eligible:readonly Candidate[],explicitFile:string|undefined):Candidate|undefined {
    // Scan order is newest first. Superseded attempts are excluded by scan.
    const row=eligible[0];
    if(!row)return undefined;
    const p=row.pkg!;
    if(!explicitFile&&eligible.some(other=>other!==row&&other.manifest&&sameLogicalChange(p.manifest,other.manifest)&&other.manifest.change.attempt===p.manifest.change.attempt&&
        (JSON.stringify(other.manifest.supersedes??[])!==JSON.stringify(p.manifest.supersedes??[])||JSON.stringify(other.manifest.resolves??[])!==JSON.stringify(p.manifest.resolves??[])||other.pkg!.message!==p.message||other.pkg!.patch.length!==p.patch.length||other.pkg!.patch.some((byte,i)=>byte!==p.patch[i]))))throw Error('Different packages claim the same change and attempt; select one with --file');
    return row;
}

export function groupArrivals(found:readonly Discovered[],project:string){
    const groups=new Map<string,Discovered[]>(),invalid:Candidate[]=[];
    // Group by logical change, retaining all highest-attempt payloads so the
    // existing ambiguity guard can refuse conflicting duplicate downloads.
    for(const entry of [...found].reverse()){
        const m=entry.pkg?.manifest;
        if(!m){invalid.push({path:entry.path,state:'invalid',reason:entry.reason??'Invalid delivery'});continue;}
        if(m.project!==project)continue;
        const key=logicalKey(m),group=groups.get(key),attempt=group?.[0]?.pkg?.manifest.change.attempt??0;
        if(m.change.attempt>attempt){groups.delete(key);groups.set(key,[entry]);}
        else if(m.change.attempt===attempt)group!.push(entry);
    }
    return {groups,invalid};
}
