import {gitAt} from './git-process';

/** Local tag observations only; no registry queries or implicit fetch. */
export async function localReleaseTags(directory:string){
    const git=gitAt(directory);
    const raw=await git('for-each-ref','--format=%(refname:strip=2)%00%(objecttype)%00%(objectname)%00%(*objecttype)%00%(*objectname)%00%(creatordate:iso-strict)','refs/tags/v*');
    return raw.split(/\r?\n/).filter(Boolean).flatMap(line=>{
        const [tag,type,object,peeledType,peeled,date]=line.split('\0');
        // Release tags produced by Laoban are annotated commit tags. Also
        // support ordinary lightweight commit tags, not tags of trees/blobs.
        const revision=type==='commit'?object:peeledType==='commit'?peeled:undefined;
        return tag&&revision&&date?[{tag,revision,date}]:[];
    });
}
