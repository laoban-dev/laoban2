import type {RevisionHistory} from '../planner/history';
import {releaseHistory,releaseTags} from './history';
import type {ReleaseTag} from './history';
import type {DeliveryHistoryRecord} from '../index';

export interface ReleaseAccess {
    readonly head:(directory:string)=>Promise<string>;
    readonly status:(directory:string)=>Promise<string>;
    readonly revisionHistory:(directory:string,revision:string)=>Promise<RevisionHistory>;
    readonly releaseTags:(directory:string)=>Promise<readonly ReleaseTag[]>;
    readonly deliverySessions?:(directory:string)=>Promise<readonly DeliveryHistoryRecord[]>;
}

function settledValue<T>(result:PromiseSettledResult<T>):T{
    if(result.status==='rejected')throw result.reason;
    return result.value;
}

/** Reuse the existing exact-revision history acquisition. Most repositories
 * need one read; also acquire histories of tagged releases off HEAD. */
export async function acquireReleaseHistory(access:ReleaseAccess,directory:string){
    // Do not return while another Git read still owns resources in this directory.
    const [headResult,tagsResult,statusResult]=await Promise.allSettled([access.head(directory),access.releaseTags(directory),access.status(directory)]);
    const head=settledValue(headResult),observedTags=settledValue(tagsResult),status=settledValue(statusResult);
    const tags=releaseTags(observedTags);
    const sessions=await access.deliverySessions?.(directory).catch(()=>undefined);
    const revisions=new Map<string,RevisionHistory['revisions'][number]>();
    const commits=new Map<string,NonNullable<RevisionHistory['commits']>[number]>();
    let complete=true;
    for(const revision of [head,...tags.map(t=>t.revision)]){
        if(revisions.has(revision))continue;
        const history=await access.revisionHistory(directory,revision);
        if(history.head!==revision||!history.commits)throw Error('Commit history unavailable for '+revision);
        complete=complete&&history.complete;
        for(const entry of history.revisions)revisions.set(entry.revision,entry);
        for(const entry of history.commits)commits.set(entry.revision,entry);
        if(!revisions.has(revision)||!commits.has(revision))throw Error('Incomplete Git history acquisition for '+revision);
    }
    return releaseHistory({history:{head,complete,commits:[...commits.values()],revisions:[...revisions.values()]},tags,dirty:!!status,...(sessions?{sessions}:{})});
}
