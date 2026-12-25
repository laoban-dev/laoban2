export type GitSnapshot=
    | {readonly kind:'repository';readonly commitSha:string|null;readonly commitMessage:string|null;readonly dirty:boolean;readonly changedFiles:readonly string[]}
    | {readonly kind:'unavailable';readonly reason:string};

export function formatGitSnapshot(git:GitSnapshot):string{
    if(git.kind==='unavailable')return 'Git: unavailable';
    const subject=git.commitMessage?.split(/\r?\n/,1)[0]?.replace(/[\u0000-\u001f\u007f-\u009f]/g,' ')??'';
    return 'Git: '+(git.commitSha?.slice(0,12)??'(no commit)')+(git.dirty?' [dirty]':'')+(subject?' — '+subject:'');
}

/** Accept only the persisted shape, including the dirty/list invariant. */
export function isGitSnapshot(input:unknown):input is GitSnapshot{
    if(typeof input!=='object'||input===null)return false;
    const g=input as Record<string,unknown>;
    if(g.kind==='unavailable')return typeof g.reason==='string';
    return g.kind==='repository'&&
        (g.commitSha===null&&g.commitMessage===null||typeof g.commitSha==='string'&&/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(g.commitSha)&&typeof g.commitMessage==='string')&&
        Array.isArray(g.changedFiles)&&g.changedFiles.every(f=>typeof f==='string'&&f.length>0)&&g.dirty===(g.changedFiles.length>0);
}
