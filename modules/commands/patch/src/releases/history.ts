import {releaseVersion} from '@laoban/script-config';
import {deliveryCommitDetails,subject} from '../delivery/commit-trailers';
import {revisionAncestry} from '../planner/history';
import type {RevisionHistory} from '../planner/history';
import type {DeliveryHistoryRecord} from '../index';
import {sessionProvenance} from './session-provenance';
import type {SessionProvenance} from './session-provenance';

export interface ReleaseTag {
    readonly tag:string;readonly revision:string;readonly date:string;
}
export interface Release extends ReleaseTag {readonly version:string}
type GitCommit=NonNullable<RevisionHistory['commits']>[number];
export interface ReleaseCommit {
    readonly revision:string;readonly subject:string;readonly message:string;
    readonly delivery:NonNullable<ReturnType<typeof deliveryCommitDetails>>|null;
    readonly sessionProvenance?:SessionProvenance;
}
export interface ReleaseSnapshot {
    readonly history:RevisionHistory & {readonly commits:NonNullable<RevisionHistory['commits']>};readonly tags:readonly Release[];readonly dirty:boolean;
    readonly sessions?:readonly DeliveryHistoryRecord[];
}
export const releaseTags=(tags:readonly ReleaseTag[]):Release[]=>tags.flatMap(tag=>{
    const version=releaseVersion(tag.tag.slice(1));
    return tag.tag.startsWith('v')&&'value' in version?[{...tag,version:version.value}]:[];
}).sort((a,b)=>Date.parse(b.date)-Date.parse(a.date)||a.tag.localeCompare(b.tag));

const releaseCommit=(recover:ReturnType<typeof sessionProvenance>,commit:GitCommit):ReleaseCommit=>{
    const delivery=deliveryCommitDetails(commit.message)??null,recovered=recover(commit.revision,delivery);
    return {revision:commit.revision,subject:subject(commit.message),message:commit.message.trim(),delivery,
        ...(recovered?{sessionProvenance:recovered}:{})};
};
export const releasePatchNumber=(commit:ReleaseCommit)=>commit.delivery?.patchNumber??commit.sessionProvenance?.patchNumber;
export const releaseFilename=(commit:ReleaseCommit)=>commit.delivery?.filename??commit.sessionProvenance?.filename;

export function releaseHistory(snapshot:ReleaseSnapshot){
    const {history,tags,dirty}=snapshot,ancestry=revisionAncestry(history);
    const recover=sessionProvenance(snapshot.sessions??[]);
    const commits=history.commits.map(commit=>releaseCommit(recover,commit));
    const contains=(before:string,after:string)=>ancestry.contains(before,after);
    const reachable=(revision:string)=>contains(revision,history.head);
    const strictAncestor=(before:Release,after:Release)=>before.revision!==after.revision&&contains(before.revision,after.revision);
    // Maximal ancestral release revisions, not SemVer or timestamps, define
    // the comparison boundary. Incomparable tips and aliases remain visible.
    const latest=(candidates:readonly Release[])=>candidates.filter(a=>!candidates.some(b=>strictAncestor(a,b)));
    const earliest=(candidates:readonly Release[])=>candidates.filter(a=>!candidates.some(b=>strictAncestor(b,a)));
    const lookup=(version:string)=>{
        const found=tags.find(t=>t.version===version);
        if(!found)throw Error('Unknown local release: '+version+'; fetch release tags if required');
        return found;
    };
    const summary={head:history.head,complete:history.complete,dirty,tagScope:'local' as const,sessionEvidence:snapshot.sessions?'available' as const:'unavailable' as const};
    const comparison=(revision:string,target:Release|null,from?:Release)=>{
        const candidates=latest(tags.filter(t=>contains(t.revision,revision)&&(!target||t.revision!==revision)));
        const baseline=from??candidates[0]??null;
        if(baseline&&!contains(baseline.revision,revision))throw Error('Release '+baseline.version+' is not an ancestor of '+revision+'; choose an ancestral --since version');
        const included=ancestry.ancestors(revision),excluded=baseline?ancestry.ancestors(baseline.revision):new Set<string>();
        const changes=commits.filter(c=>included.has(c.revision)&&!excluded.has(c.revision));
        return {...summary,revision,target,baseline,baselineAlternatives:from?[]:candidates.slice(1),commits:changes};
    };
    return {
        history:()=>({...summary,releases:tags.map(tag=>({...tag,reachableFromHead:reachable(tag.revision)}))}),
        changes:(since?:string)=>comparison(history.head,null,since===undefined?undefined:lookup(since)),
        show:(version:string)=>{const target=lookup(version);return comparison(target.revision,target);},
        patch:(number:number)=>({...summary,number,commitsWithoutPatchNumber:commits.filter(c=>releasePatchNumber(c)===undefined).length,
            matches:commits.filter(c=>releasePatchNumber(c)===number).map(commit=>{
                const releases=tags.filter(tag=>contains(commit.revision,tag.revision));
                return {commit,reachableFromHead:reachable(commit.revision),releases,firstReleases:earliest(releases)};
            })})
    };
}
export type ReleaseHistory=ReturnType<typeof releaseHistory>;
export type ReleaseComparison=ReturnType<ReleaseHistory['changes']>;
