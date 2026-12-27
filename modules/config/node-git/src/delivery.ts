import {execute,gitAt,gitInputAt} from './git-process';
import {lstat,readFile,readdir,writeFile,mkdir,rm,mkdtemp,rename,rmdir,realpath} from 'node:fs/promises';
import {homedir} from 'node:os';
import {join,resolve,isAbsolute,basename,dirname} from 'node:path';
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
    const git=(root:string,...args:string[])=>gitAt(root)(...args);
    const applyInput=(root:string,bytes:Uint8Array,...options:string[])=>gitInputAt(root)(bytes,'apply',...options,'--','-');
    const logEntries=(raw:string)=>{
        const fields=raw.split('\0'),entries:{revision:string;message:string}[]=[];
        for(let i=0;i+1<fields.length;i+=2)if(fields[i])entries.push({revision:fields[i]!,message:fields[i+1]!});
        return entries;
    };
    // patch-id is computed by Git, not by comparing context-sensitive text.
    const patchIds=(root:string,input:Uint8Array|string)=>gitInputAt(root)(input,'patch-id','--stable');
    // Resolve the worktree's administrative directory once as part of the
    // command's repository location. Only fixed, worktree-local names use it.
    // Standalone adapter calls without a location retain Git's path resolution.
    const repository=async(directory:string)=>{
        const lines=(await git(directory,'rev-parse','--show-toplevel','--absolute-git-dir')).replace(/\r?\n$/,'').split(/\r?\n/);
        if(lines.length===2&&lines.every(isAbsolute))return {root:await realpath(lines[0]!),gitDirectory:lines[1]!};
        // A newline in a legal Unix path makes the two-line response ambiguous.
        return {root:await root(directory),gitDirectory:(await git(directory,'rev-parse','--absolute-git-dir')).replace(/\r?\n$/,'')};
    };
    const gitPath=async(root:string,name:string,gitDirectory?:string)=>gitDirectory===undefined
        ?resolve(root,(await git(root,'rev-parse','--git-path',name)).replace(/\r?\n$/,'')):join(gitDirectory,name);
    const receiptPath=(root:string,gitDirectory?:string)=>gitPath(root,'laoban-delivery.json',gitDirectory);
    const head=async(root:string)=>(await git(root,'rev-parse','--verify','HEAD')).trim();
    const status=(root:string)=>git(root,'status','--porcelain=v1','-z','--untracked-files=all','--no-renames','--ignore-submodules=none');
    const tree=async(root:string)=>(await git(root,'write-tree')).trim();
    const branch=async(root:string)=>(await git(root,'symbolic-ref','--quiet','HEAD')).trim();
    const operationPaths=async(root:string,names:readonly string[])=>{
        const lines=(await git(root,'rev-parse',...names.flatMap(name=>['--git-path',name]))).replace(/\r?\n$/,'').split(/\r?\n/);
        // Git's paths are newline-delimited. Fall back for ambiguous output.
        return lines.length===names.length&&lines.every(Boolean)
            ?lines.map(path=>resolve(root,path)):Promise.all(names.map(name=>gitPath(root,name)));
    };
    const idle=async(root:string,gitDirectory?:string)=>{
        await branch(root); // do not integrate on detached HEAD
        const names=['MERGE_HEAD','CHERRY_PICK_HEAD','REVERT_HEAD','rebase-merge','rebase-apply','sequencer'];
        const locations=gitDirectory!==undefined?names.map(name=>join(gitDirectory,name)):await operationPaths(root,names);
        for(const [i,name] of names.entries()){
            try{await lstat(locations[i]!);throw Error('Git operation in progress: '+name);}
            catch(e){if(!missing(e))throw e;}
        }
    };
    const applyOptions=['--index','--no-ignore-whitespace','--whitespace=warn'];
    const strictCheck=async(root:string,bytes:Uint8Array,reverse:boolean):Promise<string|null>=>{
        try{await applyInput(root,bytes,'--check',...applyOptions,...(reverse?['--reverse']:[]));return null;}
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
    // Git resolves quoted paths, while the caller preserves the original bytes.
    // A unique destination per section is required for either omission rule.
    const sectionPaths=async(root:string,bytes:Uint8Array,count:number)=>{
        const paths=(await applyInput(root,bytes,'--numstat','-z'))
            .split('\0').filter(Boolean).map(record=>/^[-\d]+\t[-\d]+\t([\s\S]+)$/.exec(record)?.[1]);
        if(paths.length!==count||paths.some(path=>!path||path.includes('\uFFFD'))||new Set(paths).size!==paths.length)return undefined;
        return paths as string[];
    };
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
        try{
            // Validate the entire patch before omitting anything. Reject repeated
            // destinations: a later section may depend on an earlier section.
            const allPaths=await sectionPaths(root,bytes,sections.length);
            if(!allPaths)return original;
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
    // Only try narrowly recognised conflicts on ordinary text modifications.
    // If ANY conflict is unrecognised, leave the entire integration unresolved.
    // Reapply every non-resolved section from HEAD to prove Git did not leave a
    // partial result when its first apply returned a failure.
    const resolveConflicts=async(root:string,revision:string,bytes:Uint8Array,unmerged:string,
                                 dir:string,atIndex:(...args:string[])=>Promise<string>,
                                 applyAtIndex:(bytes:Uint8Array,...options:string[])=>Promise<string>):Promise<boolean>=>{
        const raw=Buffer.from(bytes).toString('latin1');
        if(!raw.startsWith('diff --git '))return false;
        const sections=raw.split(/(?<=\n)(?=diff --git )/);
        const headers=sections.map(section=>section.split(/\n(?=@@ |GIT binary patch|Binary files )/,1)[0]!);
        if(headers.some(header=>/^(?:rename|copy) (?:from|to) /m.test(header)))return false;
        const paths=await sectionPaths(root,bytes,sections.length);
        if(!paths)return false;
        type Stage={readonly mode:string;readonly blob:string};
        const byPath=new Map<string,Map<number,Stage>>();
        for(const line of unmerged.split('\0').filter(Boolean)){
            const match=/^(100644|100755) ([a-f0-9]+) ([123])\t([\s\S]+)$/.exec(line);
            if(!match)return false;
            const [,mode,blob,stage,path]=match;
            if(!paths.includes(path!))return false;
            const stages=byPath.get(path!)??new Map<number,Stage>();
            if(stages.has(Number(stage)))return false;
            stages.set(Number(stage),{mode:mode!,blob:blob!});byPath.set(path!,stages);
        }
        if(!byPath.size)return false;
        const proposals:{path:string;mode:string;file:string}[]=[];
        const rules=()=>require('./conflict-resolution') as typeof import('./conflict-resolution');
        const readText=async(blob:string)=>{
            const {stdout}=await execute('git',['--no-optional-locks','-C',root,'cat-file','blob',blob],
                {encoding:'buffer',windowsHide:true,maxBuffer:2*1024*1024});
            return new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(stdout);
        };
        for(const [path,stages] of byPath){
            const base=stages.get(1),ours=stages.get(2),theirs=stages.get(3);
            if(!base||!ours||!theirs||base.mode!==ours.mode||base.mode!==theirs.mode)return false;
            const header=headers[paths.indexOf(path)]!;
            if(/^(?:new file mode|deleted file mode|old mode|new mode) /m.test(header))return false;
            const index=/^index ([a-f0-9]{7,64})\.\.([a-f0-9]{7,64}) (100644|100755)$/m.exec(header);
            // Git already established the full stage identities. Also check
            // they agree with the supplied (possibly abbreviated) index line.
            if(!index||!base.blob.startsWith(index[1]!)||!theirs.blob.startsWith(index[2]!)||base.mode!==index[3])return false;
            if(!/\.(?:ts|mjs|js|cjs)$/.test(path))return false;
            const [b,o,t]=await Promise.all([readText(base.blob),readText(ours.blob),readText(theirs.blob)]);
            let merged=rules().mergeAppendedTests(path,b,o,t);
            if(merged===undefined&&rules().interfaceConflictEligible(path,b,o,t)){
                const prefix=join(dir,'region-'+proposals.length);
                const files=[prefix+'-current',prefix+'-base',prefix+'-incoming'];
                await Promise.all(files.map((file,i)=>writeFile(file,[o,b,t][i]!,{flag:'wx'})));
                // Git's diff3 output retains independent edits outside the
                // conflicting regions. A non-conflict command error is fatal.
                let diff3:string|undefined,count=0;
                try{
                    await execute('git',['merge-file','-p','--diff3',
                        ...rules().conflictLabels.flatMap(label=>['-L',label]),...files],
                        {encoding:'utf8',windowsHide:true,maxBuffer:8*1024*1024});
                }catch(e){
                    const failure=e as {code?:unknown;stdout?:unknown};
                    if(typeof failure.code==='number'&&failure.code>0&&failure.code<127&&typeof failure.stdout==='string'){
                        diff3=failure.stdout;count=failure.code;
                    }
                }
                if(diff3!==undefined)merged=rules().mergeIncorporatedMembers(path,b,o,t,diff3,count);
            }
            if(merged===undefined)return false;
            const file=join(dir,'resolved-'+proposals.length);await writeFile(file,merged,{flag:'wx'});
            proposals.push({path,mode:ours.mode,file});
        }
        // All conflicts have a proof. Rebuild the other changes from scratch
        // in the same disposable index, before accepting any proposed blob.
        await atIndex('read-tree',revision);
        const other=sections.filter((_,i)=>!byPath.has(paths[i]!)).join('');
        if(other){
            await applyAtIndex(Buffer.from(other,'latin1'),'--cached','--3way','--no-ignore-whitespace','--whitespace=warn');
        }
        if(await atIndex('ls-files','--unmerged','-z'))return false;
        for(const proposal of proposals){
            const blob=(await atIndex('hash-object','-w','--no-filters','--',proposal.file)).trim();
            await atIndex('update-index','--cacheinfo',proposal.mode+','+blob+','+proposal.path);
        }
        return !(await atIndex('ls-files','--unmerged','-z'));
    };
    // Ask Git to merge into a private index seeded from the exact inspected HEAD.
    // No checkout, environment mutation, real-index writes or working-tree writes.
    const mergePatch=async(root:string,revision:string,bytes:Uint8Array,gitDirectory?:string):Promise<ThreeWayPatch>=>{
        const dir=await mkdtemp(await gitPath(root,'laoban-merge-',gitDirectory));
        try{
            const env={...process.env,GIT_INDEX_FILE:join(dir,'index')};
            const atIndex=gitAt(root,env);
            const applyAtIndex=(input:Uint8Array,...options:string[])=>gitInputAt(root,env)(input,'apply',...options,'--','-');
            await atIndex('read-tree',revision);
            const remaining=await remainingPatch(root,revision,bytes,async present=>{
                await applyAtIndex(present,'--cached','--check','--reverse','--no-ignore-whitespace','--whitespace=warn');
            }).catch(()=>({bytes,alreadyPresent:[] as string[]}));
            const evidence=remaining.alreadyPresent.length?{alreadyPresent:remaining.alreadyPresent}:{};
            if(!remaining.bytes.length)return {kind:'unchanged',...evidence};
            let problem:string|undefined,conflictExit=true;
            try{await applyAtIndex(remaining.bytes,'--cached','--3way','--no-ignore-whitespace','--whitespace=warn');}
            catch(e){const failure=e as {code?:unknown;stderr?:string};problem=failure.stderr?.trim()||String(e);conflictExit=failure.code===1;}
            // Even Git versions that return success with unmerged entries must
            // not permit a real apply. -z preserves spaces and unusual filenames.
            const unmerged=await atIndex('ls-files','--unmerged','-z');
            const conflicts=[...new Set(unmerged.split('\0').filter(Boolean).map(line=>line.slice(line.indexOf('\t')+1)))].sort();
            if(problem||conflicts.length){
                const resolved=conflictExit&&conflicts.length>0&&await resolveConflicts(root,revision,remaining.bytes,unmerged,dir,atIndex,applyAtIndex).catch(()=>false);
                if(!resolved)return {kind:'failed',problem:problem??'Git left unresolved index entries',conflicts,...evidence};
            }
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
    const readMetadata=async(root:string,name:string,gitDirectory?:string):Promise<unknown>=>{
        try{return JSON.parse(new TextDecoder().decode(await ordinaryBytes(await gitPath(root,name,gitDirectory))));}
        catch(e){if(missing(e))return undefined;throw e;}
    };
    const writeMetadata=async(root:string,name:string,data:unknown,gitDirectory?:string)=>{
        const target=await gitPath(root,name,gitDirectory),dir=await mkdtemp(join(dirname(target),'laoban-metadata-'));
        try{const path=join(dir,'data.json');await writeFile(path,JSON.stringify(data,null,2)+'\n',{flag:'wx'});await rename(path,target);}
        finally{await rm(dir,{recursive:true,force:true});}
    };
    // Store the outcome of the ordinary live-tree check independently of
    // mutable thread tags. No repository transaction lock is needed here.
    const checkFile=(revision:string)=>{
        if(!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(revision))throw Error('Invalid check revision');
        return 'laoban-check-'+revision+'.json';
    };
    const verificationState=async(root:string,revision:string,gitDirectory?:string):Promise<'pending'|'passed'|'failed'|'inconclusive'|undefined>=>{
        const value=await readMetadata(root,checkFile(revision),gitDirectory) as {state?:unknown}|undefined;
        const state=value?.state;
        return state==='pending'||state==='passed'||state==='failed'||state==='inconclusive'?state:undefined;
    };
    const recordCheck=(root:string,revision:string,state:'pending'|'passed'|'failed'|'inconclusive',gitDirectory?:string)=>writeMetadata(root,checkFile(revision),{revision,state},gitDirectory);
    return {
        root,repository,fileName:basename,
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
        revisionHistory:async(root:string,revision:string)=>{
            if(!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(revision))throw Error('Expected exact revision for history');
            const raw=await git(root,'rev-list','--parents',revision);
            const revisions=raw.trim().split(/\r?\n/).filter(Boolean).map(row=>{
                const [revision,...parents]=row.split(' ');return {revision:revision!,parents};
            });
            const complete=(await git(root,'rev-parse','--is-shallow-repository')).trim()==='false';
            const commits=logEntries(await git(root,'log','--format=%H%x00%B','-z',revision));
            return {head:revision,complete,revisions,commits};
        },
        commitInfo:async(root:string,sha:string)=>{
            const raw=await git(root,'show','-s','--no-notes','--no-show-signature','--format=%T%x00%P%x00%B',sha);
            const first=raw.indexOf('\0'),second=raw.indexOf('\0',first+1);
            const tree=raw.slice(0,first);
            if(first<0||second<0||!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(tree))throw Error('Invalid Git commit information');
            return {tree,parents:raw.slice(first+1,second).trim().split(' ').filter(Boolean),message:raw.slice(second+1)};
        },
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
            await applyInput(root,checked.bytes,...applyOptions);
        },
        readReceipt:(root:string,gitDirectory?:string)=>readMetadata(root,'laoban-delivery.json',gitDirectory),
        writeReceipt:(root:string,data:unknown,gitDirectory?:string)=>writeMetadata(root,'laoban-delivery.json',data,gitDirectory),
        readPatchIds:(root:string,gitDirectory?:string)=>readMetadata(root,'laoban-patch-ids.json',gitDirectory),
        writePatchIds:(root:string,data:unknown,gitDirectory?:string)=>writeMetadata(root,'laoban-patch-ids.json',data,gitDirectory),
        readThreads:(root:string,gitDirectory?:string)=>readMetadata(root,'laoban-threads.json',gitDirectory),
        writeThreads:(root:string,data:unknown,gitDirectory?:string)=>writeMetadata(root,'laoban-threads.json',data,gitDirectory),
        clearReceipt:async(root:string,gitDirectory?:string)=>rm(await receiptPath(root,gitDirectory),{force:true}),
        lock:async<T>(root:string,work:()=>Promise<T>,gitDirectory?:string):Promise<T>=>{
            const lock=await gitPath(root,'laoban-delivery.lock',gitDirectory);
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
        commit:async(root:string,message:string)=>{await gitInputAt(root)(new TextEncoder().encode(message),'commit','--file=-','--cleanup=verbatim');return head(root);},
        tag:async(root:string,thread:string,sha:string)=>{await git(root,'update-ref','refs/tags/laoban/thread/'+thread,sha);},
        threads:async(root:string)=>(await git(root,'for-each-ref','--format=%(refname:strip=4)%09%(objectname)','refs/tags/laoban/thread/')).split(/\r?\n/).filter(Boolean),
    };
}
