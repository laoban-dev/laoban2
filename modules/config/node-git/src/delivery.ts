import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {lstat,readFile,readdir,writeFile,mkdir,rm,mkdtemp,rename,rmdir} from 'node:fs/promises';
import {homedir} from 'node:os';
import {join,resolve,isAbsolute,basename} from 'node:path';
const execute=promisify(execFile);
const delay=(ms:number)=>new Promise<void>(resolve=>setTimeout(resolve,ms));
const missing=(e:unknown)=>(e as {code?:string}).code==='ENOENT';
const limit=64*1024*1024;
async function ordinaryBytes(file:string):Promise<Uint8Array>{
    const stat=await lstat(file);
    if(!stat.isFile()||stat.size>limit)throw Error('Expected ordinary delivery file within 64 MiB: '+file);
    const bytes=await readFile(file);
    if(bytes.length>limit)throw Error('Delivery exceeds 64 MiB: '+file);
    return bytes;
}
// Only hunk payload lines carry source-file line endings. Preserve headers,
// binary patches and literal final characters on lines without a newline.
function withHunkEndings(section:string,ending:string):string{
    const lines=section.split('\n');
    let hunk=false;
    return lines.map((line,i)=>{
        if(line.startsWith('@@ '))hunk=true;
        if(!hunk||![' ','+','-'].includes(line[0]??'')||
            lines[i+1]?.startsWith('\\ No newline at end of file'))return line;
        return line.replace(/\r$/,'')+ending;
    }).join('\n');
}

interface CheckedPatch {readonly bytes:Uint8Array;readonly problem:string|null}
export type ThreeWayPatch = {readonly alreadyPresent?:readonly string[]} & (
    | {readonly kind:'merged';readonly patch:Uint8Array;readonly tree:string}
    | {readonly kind:'unchanged'}
    | {readonly kind:'failed';readonly problem:string;readonly conflicts:readonly string[]});

export function nativeDeliveryAccess(root:(directory:string)=>Promise<string>){
    const git=(root:string,...args:string[])=>execute('git',['--no-optional-locks','-C',root,...args],
        {encoding:'utf8',windowsHide:true,maxBuffer:32*1024*1024}).then(r=>r.stdout);
    const logEntries=(raw:string)=>{
        const fields=raw.split('\0'),entries:{revision:string;message:string}[]=[];
        for(let i=0;i+1<fields.length;i+=2)if(fields[i])entries.push({revision:fields[i]!,message:fields[i+1]!});
        return entries;
    };
    // patch-id is computed by Git, not by comparing context-sensitive text.
    const patchIds=(root:string,input:Uint8Array|string)=>new Promise<string>((resolve,reject)=>{
        const child=execFile('git',['--no-optional-locks','-C',root,'patch-id','--stable'],{encoding:'utf8',windowsHide:true,maxBuffer:32*1024*1024},(error,stdout)=>error?reject(error):resolve(stdout));
        child.stdin?.on('error',()=>{});child.stdin?.end(input);
    });
    const gitPath=async(root:string,name:string)=>resolve(root,(await git(root,'rev-parse','--git-path',name)).trim());
    const receiptPath=(root:string)=>gitPath(root,'laoban-delivery.json');
    const head=async(root:string)=>(await git(root,'rev-parse','--verify','HEAD')).trim();
    const status=(root:string)=>git(root,'status','--porcelain=v1','-z','--untracked-files=all','--no-renames','--ignore-submodules=none');
    const tree=async(root:string)=>(await git(root,'write-tree')).trim();
    const branch=async(root:string)=>(await git(root,'symbolic-ref','--quiet','HEAD')).trim();
    const idle=async(root:string)=>{
        await branch(root); // do not integrate on detached HEAD
        for(const name of ['MERGE_HEAD','CHERRY_PICK_HEAD','REVERT_HEAD','rebase-merge','rebase-apply','sequencer']){
            try{await lstat(await gitPath(root,name));throw Error('Git operation in progress: '+name);}
            catch(e){if(!missing(e))throw e;}
        }
    };
    const withPatch=async<T>(root:string,bytes:Uint8Array,work:(file:string)=>Promise<T>)=>{
        const dir=await mkdtemp(await gitPath(root,'laoban-patch-'));
        try{const path=join(dir,'change.patch');await writeFile(path,bytes,{flag:'wx'});return await work(path);}
        finally{await rm(dir,{recursive:true,force:true});}
    };
    const applyOptions=['--index','--no-ignore-whitespace','--whitespace=warn'];
    const strictCheck=async(root:string,bytes:Uint8Array,reverse:boolean):Promise<string|null>=>{
        try{await withPatch(root,bytes,path=>git(root,'apply','--check',...applyOptions,...(reverse?['--reverse']:[]),'--',path));return null;}
        catch(e){return (e as {stderr?:string}).stderr?.trim()||String(e);}
    };
    const checkedPatch=async(root:string,bytes:Uint8Array,reverse=false):Promise<CheckedPatch>=>{
        const problem=await strictCheck(root,bytes,reverse);
        if(!problem)return {bytes,problem:null};
        // Latin-1 is a byte-for-byte round trip, including non-UTF-8 content.
        // Only Git-format patches are eligible; never rewrite binary payloads.
        const raw=Buffer.from(bytes).toString('latin1');
        if(!raw.startsWith('diff --git '))return {bytes,problem};
        const sections=raw.split(/(?<=\n)(?=diff --git )/);
        const resolved:string[]=[];
        for(const section of sections){
            if(sections.length>1&&!await strictCheck(root,Buffer.from(section,'latin1'),reverse)){
                resolved.push(section);continue;
            }
            let matching:string|undefined;
            for(const ending of ['','\r']){
                const candidate=withHunkEndings(section,ending);
                if(candidate!==section&&!await strictCheck(root,Buffer.from(candidate,'latin1'),reverse)){
                    matching=candidate;break;
                }
            }
            if(matching===undefined)return {bytes,problem};
            resolved.push(matching);
        }
        const candidate=Buffer.from(resolved.join(''),'latin1');
        // Validate the entire assembled patch too, not just individual files.
        if(sections.length>1&&await strictCheck(root,candidate,reverse))return {bytes,problem};
        return {bytes:candidate,problem:null};
    };
    const applyCheck=async(root:string,bytes:Uint8Array,reverse=false)=>
        (await checkedPatch(root,bytes,reverse)).problem;
    // Only omit whole file changes whose destination blob AND mode exactly
    // match the inspected revision. Git parses paths (including spaces/quotes)
    // and validates patch syntax; no hunk matching or abbreviated hash guesses.
    const remainingPatch=async(root:string,revision:string,bytes:Uint8Array,reverseCheck:(bytes:Uint8Array)=>Promise<void>)=>{
        const original={bytes,alreadyPresent:[] as string[]};
        const raw=Buffer.from(bytes).toString('latin1');
        if(!raw.startsWith('diff --git '))return original;
        const sections=raw.split(/(?<=\n)(?=diff --git )/);
        const headers=sections.map(section=>section.split(/\n(?=@@ |GIT binary patch|Binary files )/,1)[0]!);
        // A rename/copy has two endpoints and can interact with other sections.
        // Keep such patches intact rather than reason about dependent paths.
        if(headers.some(header=>/^(?:rename|copy) (?:from|to) /m.test(header)))return original;
        const identities=headers.map(header=>{
            if(/^(?:deleted file mode|old mode|new mode) /m.test(header))return undefined;
            const matches=[...header.matchAll(/^index ([a-f0-9]+)\.\.([a-f0-9]+)(?: (100644|100755))?$/gm)];
            if(matches.length!==1)return undefined;
            const [,old,blob,mode]=matches[0]!;
            const newMode=/^new file mode (100644|100755)$/m.exec(header)?.[1];
            if(!blob||!old||!(/^[a-f0-9]{40}$|^[a-f0-9]{64}$/.test(blob))||old.length!==blob.length||
                (newMode?!/^0+$/.test(old)||!!mode:!mode||/^0+$/.test(old)))return undefined;
            return {blob,mode:mode??newMode};
        });
        if(!identities.some(Boolean))return original;
        const treeEntries=new Map<string,{mode:string;blob:string}>();
        for(const entry of (await git(root,'ls-tree','-r','-z',revision)).split('\0')){
            const match=/^(100644|100755) blob ([a-f0-9]+)\t([\s\S]+)$/.exec(entry);
            if(match&&!match[3]!.includes('\uFFFD'))treeEntries.set(match[3]!,{mode:match[1]!,blob:match[2]!});
        }
        const matchingBlobs=new Set([...treeEntries.values()].map(({mode,blob})=>mode+' '+blob));
        if(!identities.some(identity=>identity&&matchingBlobs.has(identity.mode+' '+identity.blob)))return original;
        const paths=async(input:Uint8Array)=>withPatch(root,input,async file=>{
            const records=(await git(root,'apply','--numstat','-z','--',file)).split('\0').filter(Boolean);
            return records.map(record=>/^[-\d]+\t[-\d]+\t([\s\S]+)$/.exec(record)?.[1]);
        });
        try{
            // Validate the entire patch before omitting anything. Reject repeated
            // destinations: a later section may depend on an earlier section.
            const allPaths=await paths(bytes);
            if(allPaths.length!==sections.length||allPaths.some(path=>!path||path.includes('\uFFFD'))||
                new Set(allPaths).size!==allPaths.length)return original;
            const remaining:string[]=[],present:string[]=[],alreadyPresent:string[]=[];
            for(let i=0;i<sections.length;i++){
                const identity=identities[i],path=allPaths[i]!,entry=treeEntries.get(path);
                if(identity&&entry&&identity.blob===entry.blob&&identity.mode===entry.mode){
                    alreadyPresent.push(path);present.push(sections[i]!);
                }else remaining.push(sections[i]!);
            }
            if(!alreadyPresent.length)return original;
            // Also verify the declared postimages agree with the supplied hunks
            // (a hand-edited patch may have stale index headers). One read-only
            // reverse check in the private index is sufficient for the set.
            await reverseCheck(Buffer.from(present.join(''),'latin1'));
            return {bytes:Buffer.from(remaining.join(''),'latin1'),alreadyPresent};
        }catch{return original;} // malformed patch: leave diagnosis to Git
    };
    // Ask Git to merge into a private index seeded from the exact inspected HEAD.
    // No checkout, environment mutation, real-index writes or working-tree writes.
    const mergePatch=async(root:string,revision:string,bytes:Uint8Array):Promise<ThreeWayPatch>=>{
        const dir=await mkdtemp(await gitPath(root,'laoban-merge-'));
        try{
            const env={...process.env,GIT_INDEX_FILE:join(dir,'index')};
            const atIndex=(...args:string[])=>execute('git',['--no-optional-locks','-C',root,...args],
                {env,encoding:'utf8',windowsHide:true,maxBuffer:32*1024*1024}).then(r=>r.stdout);
            await atIndex('read-tree',revision);
            const remaining=await remainingPatch(root,revision,bytes,async present=>{
                const file=join(dir,'present.patch');await writeFile(file,present,{flag:'wx'});
                await atIndex('apply','--cached','--check','--reverse','--no-ignore-whitespace','--whitespace=warn','--',file);
            }).catch(()=>({bytes,alreadyPresent:[] as string[]}));
            const evidence=remaining.alreadyPresent.length?{alreadyPresent:remaining.alreadyPresent}:{};
            if(!remaining.bytes.length)return {kind:'unchanged',...evidence};
            const path=join(dir,'change.patch');await writeFile(path,remaining.bytes,{flag:'wx'});
            let problem:string|undefined;
            try{await atIndex('apply','--cached','--3way','--no-ignore-whitespace','--whitespace=warn','--',path);}
            catch(e){problem=(e as {stderr?:string}).stderr?.trim()||String(e);}
            // Even Git versions that return success with unmerged entries must
            // not permit a real apply. -z preserves spaces and unusual filenames.
            const unmerged=await atIndex('ls-files','--unmerged','-z');
            const conflicts=[...new Set(unmerged.split('\0').filter(Boolean).map(line=>line.slice(line.indexOf('\t')+1)))].sort();
            if(problem||conflicts.length)return {kind:'failed',problem:problem??'Git left unresolved index entries',conflicts,...evidence};
            const merged=(await atIndex('write-tree')).trim();
            const original=(await git(root,'rev-parse','--verify',revision+'^{tree}')).trim();
            if(merged===original)return {kind:'unchanged',...evidence};
            // Materialise only a binary-safe Git delta from HEAD to the verified
            // tree. Keep the original patch untouched for history and handover.
            const {stdout:patch}=await execute('git',['--no-optional-locks','-C',root,'diff','--binary','--full-index',
                '--no-ext-diff','--no-textconv','--no-color','--no-renames','--no-relative','--unified=3','--src-prefix=a/','--dst-prefix=b/',original,merged,'--'],
                {encoding:'buffer',windowsHide:true,maxBuffer:limit});
            const checked=await checkedPatch(root,patch);
            if(checked.problem)return {kind:'failed',problem:'Merged tree delta cannot be applied to the live workspace: '+checked.problem,conflicts:[],...evidence};
            return {kind:'merged',patch:checked.bytes,tree:merged,...evidence};
        }finally{await rm(dir,{recursive:true,force:true});}
    };
    const readMetadata=async(root:string,name:string):Promise<unknown>=>{
        try{return JSON.parse(new TextDecoder().decode(await ordinaryBytes(await gitPath(root,name))));}
        catch(e){if(missing(e))return undefined;throw e;}
    };
    const writeMetadata=async(root:string,name:string,data:unknown)=>{
        const target=await gitPath(root,name),dir=await mkdtemp(await gitPath(root,'laoban-metadata-'));
        try{const path=join(dir,'data.json');await writeFile(path,JSON.stringify(data,null,2)+'\n',{flag:'wx'});await rename(path,target);}
        finally{await rm(dir,{recursive:true,force:true});}
    };
    // Store the outcome of the ordinary live-tree check independently of
    // mutable thread tags. No repository transaction lock is needed here.
    const checkFile=(revision:string)=>{
        if(!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(revision))throw Error('Invalid check revision');
        return 'laoban-check-'+revision+'.json';
    };
    const verificationState=async(root:string,revision:string):Promise<'pending'|'passed'|'failed'|'inconclusive'|undefined>=>{
        const value=await readMetadata(root,checkFile(revision)) as {state?:unknown}|undefined;
        const state=value?.state;
        return state==='pending'||state==='passed'||state==='failed'||state==='inconclusive'?state:undefined;
    };
    const recordCheck=(root:string,revision:string,state:'pending'|'passed'|'failed'|'inconclusive')=>writeMetadata(root,checkFile(revision),{revision,state});
    return {
        root,fileName:basename,
        defaultDirectory:()=>join(homedir(),'Downloads'),
        directory:(root:string,path:string)=>isAbsolute(path)?path:resolve(root,path),
        read:ordinaryBytes,
        list:async(directory:string,scanLimit:number)=>{
            try{
                const entries=(await readdir(directory,{withFileTypes:true})).filter(e=>e.isFile()&&/\.zip$/i.test(e.name));
                const dated:{path:string;modified:number}[]=[];
                // The directory listing provides names and types, not modification times.
                // Bound concurrent filesystem requests rather than serialising thousands
                // of metadata reads or opening an unbounded number of handles.
                const batchSize=32;
                for(let start=0;start<entries.length;start+=batchSize){
                    await Promise.all(entries.slice(start,start+batchSize).map(async e=>{
                        const path=join(directory,e.name);
                        try{const stat=await lstat(path);if(stat.isFile())dated.push({path,modified:stat.mtimeMs});}
                        catch(error){if(!missing(error))throw error;}
                    }));
                }
                return dated.sort((a,b)=>b.modified-a.modified||(a.path<b.path?-1:a.path>b.path?1:0)).slice(0,scanLimit).map(e=>e.path);
            }catch(e){if(missing(e))return [];throw e;}
        },
        head,status,tree,idle,recordCheck,verificationState,
        isAncestor:async(root:string,ancestor:string,descendant:string)=>{
            try{await git(root,'merge-base','--is-ancestor',ancestor,descendant);return true;}
            catch(e){
                const code=(e as {code?:unknown}).code;
                if(code===1)return false;
                // A pruned historical session revision is not reachable.
                if(code===128){try{await git(root,'cat-file','-e',ancestor+'^{commit}');}
                    catch(missing){if((missing as {code?:unknown}).code===128)return false;throw missing;}}
                throw e;
            }
        },
        commitInfo:async(root:string,sha:string)=>({parents:(await git(root,'show','-s','--format=%P',sha)).trim().split(' ').filter(Boolean),message:await git(root,'show','-s','--format=%B',sha)}),
        threadDelta:async(root:string,thread:string)=>{
            const revision=(await git(root,'rev-parse','--verify','refs/tags/laoban/thread/'+thread+'^{commit}')).trim(),current=await head(root);
            return {revision,head:current,commits:await git(root,'log','--format=%h %s',revision+'..'+current),files:await git(root,'diff','--stat',revision,current,'--')};
        },
        commitTree:async(root:string,sha:string)=>(await git(root,'rev-parse','--verify',sha+'^{tree}')).trim(),
        discard:async(root:string)=>{await git(root,'restore','--source=HEAD','--staged','--worktree','--','.');},
        recent:async(root:string,depth:number)=>logEntries(await git(root,'log','-n',String(depth),'--format=%H%x00%B','-z')),
        history:async(root:string,id:string,thread?:string)=>logEntries(await git(root,'log','--fixed-strings','--grep=Change-Id: '+id,
            ...(thread?['--grep=Supersedes: '+thread+'/'+id]:[]),'--format=%H%x00%B','-z')),
        patchId:async(root:string,patch:Uint8Array)=>(await patchIds(root,patch)).trim().split(/\s+/)[0]||undefined,
        recentPatchIds:async(root:string,depth:number)=>{
            // Limit to recent non-merge commits. Use Git's binary-safe patch format.
            const raw=await git(root,'log','-n',String(depth),'--no-merges','-p','--binary','--no-ext-diff','--no-textconv','--format=medium');
            return (await patchIds(root,raw)).trim().split(/\r?\n/).filter(Boolean).map(line=>{const [patchId,revision]=line.split(/\s+/);return {patchId:patchId!,revision:revision!};});
        },
        applyCheck,mergePatch,
        apply:async(root:string,bytes:Uint8Array)=>{
            const checked=await checkedPatch(root,bytes);
            if(checked.problem)throw Error(checked.problem);
            await withPatch(root,checked.bytes,path=>git(root,'apply',...applyOptions,'--',path));
        },
        readReceipt:(root:string)=>readMetadata(root,'laoban-delivery.json'),
        writeReceipt:(root:string,data:unknown)=>writeMetadata(root,'laoban-delivery.json',data),
        readThreads:(root:string)=>readMetadata(root,'laoban-threads.json'),
        writeThreads:(root:string,data:unknown)=>writeMetadata(root,'laoban-threads.json',data),
        clearReceipt:async(root:string)=>rm(await receiptPath(root),{force:true}),
        lock:async<T>(root:string,work:()=>Promise<T>):Promise<T>=>{
            const lock=await gitPath(root,'laoban-delivery.lock');
            const deadline=Date.now()+30000;
            for(;;){
                try{await mkdir(lock);break;}
                catch(e){
                    if((e as {code?:string}).code!=='EEXIST')throw e;
                    if(Date.now()>=deadline)throw Error('Patch transaction still locked (active or interrupted): '+lock+'; inspect Git state and confirm no transaction is running before removing a stale lock');
                    await delay(50);
                }
            }
            try{return await work();}finally{await rmdir(lock);}
        },
        commit:async(root:string,message:string)=>{await withPatch(root,new TextEncoder().encode(message),file=>git(root,'commit','--file='+file,'--cleanup=verbatim'));return head(root);},
        tag:async(root:string,thread:string,sha:string)=>{await git(root,'update-ref','refs/tags/laoban/thread/'+thread,sha);},
        threads:async(root:string)=>(await git(root,'for-each-ref','--format=%(refname:strip=4)%09%(objectname)','refs/tags/laoban/thread/')).split(/\r?\n/).filter(Boolean),
    };
}
