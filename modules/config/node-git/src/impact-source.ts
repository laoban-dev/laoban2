import {relative,dirname,basename,sep} from 'node:path';
import type {ProjectSnapshot} from '@laoban/module-discovery';
import {execute,gitAt} from './git-process';
import {maxBlobBytes,withGitBlobReader} from './git-blob-reader';
import type {ReadGitBlob} from './git-blob-reader';

const shaPattern=/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
const split=(s:string)=>s.split('\0').filter(Boolean);
async function assertRevision(git:ReturnType<typeof gitAt>,sha:string){
    if(!shaPattern.test(sha)||(await git('rev-parse','--verify',sha+'^{commit}')).trim()!==sha)
        throw Error('Expected an immutable Git commit SHA');
}
/** Explicit Git snapshot delta, independent of the make baseline policy. */
export async function gitSnapshotPaths(root:string,before:ProjectSnapshot,after:ProjectSnapshot):Promise<string[]>{
    const git=gitAt(root);
    const revisions=[before,after].flatMap(s=>s.kind==='revision'?[s.sha]:[]);
    for(const revision of revisions)await assertRevision(git,revision);
    if(!revisions.length)return [];
    const changed=split(await git('diff','--relative','--name-only','-z','--no-renames','--no-ext-diff',...revisions,'--','.'));
    const untracked=revisions.length===1?split(await git('ls-files','--others','--exclude-standard','-z','--','.')):[];
    return [...new Set([...changed,...untracked])].sort();
}

type Kind='file'|'directory'|'other'|'symlink';
type Entry={kind:Kind;oid:string};
/** Read-only filesystem view of the selected project tree. No checkout,
 * index mutation, or accidental lookup of today's descriptor files. */
async function revisionFileView(root:string,sha:string){
    const git=gitAt(root);await assertRevision(git,sha);
    const entries=new Map<string,Entry>([['',{kind:'directory',oid:''}]]);
    const directories=new Map<string,{name:string;kind:Kind}[]>();
    for(const row of split(await git('ls-tree','-r','-t','-z',sha,'--','.'))){
        const match=/^(\d+) (blob|tree|commit) ([a-f0-9]+)\t([\s\S]+)$/.exec(row);
        if(!match)throw Error('Invalid Git tree entry');
        const [,mode,type,oid,file]=match;
        const kind:Kind=type==='tree'?'directory':mode==='120000'?'symlink':type==='blob'?'file':'other';
        entries.set(file!,{kind,oid:oid!});
        const parent=dirname(file!).split(sep).join('/');
        const key=parent==='.'?'':parent;
        const children=directories.get(key)??[];
        children.push({name:basename(file!),kind});directories.set(key,children);
    }
    const key=(file:string)=>relative(root,file).split(sep).join('/');
    return (readBlob:ReadGitBlob)=>({
        inspect:async(file:string)=>entries.get(key(file))?.kind,
        readDirectoryEntries:async(file:string)=>{
            const k=key(file);if(entries.get(k)?.kind!=='directory')throw Error('Not a Git tree directory: '+file);
            return directories.get(k)??[];
        },
        readBytes:async(file:string):Promise<Uint8Array>=>{
            const e=entries.get(key(file));if(e?.kind!=='file')throw Error('Not a Git tree file: '+file);
            return readBlob(e.oid);
        }
    });
}

/** Retain the standalone view for callers that do not own a read scope. */
export async function gitRevisionFiles(root:string,sha:string){
    const view=await revisionFileView(root,sha);
    return view(async oid=>(await execute('git',['--no-optional-locks','-C',root,'cat-file','blob',oid],
        {encoding:'buffer',maxBuffer:maxBlobBytes,windowsHide:true})).stdout);
}

/** Historical discovery owns its reader only until the acquisition settles. */
export async function withGitRevisionFiles<T>(root:string,sha:string,work:(files:Awaited<ReturnType<typeof gitRevisionFiles>>)=>Promise<T>):Promise<T>{
    const view=await revisionFileView(root,sha);
    return withGitBlobReader(root,read=>work(view(read)));
}
