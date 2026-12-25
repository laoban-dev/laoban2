import {registerCommand} from '@laoban/cli-transport';
import type {CliTypeclass} from '@laoban/cli-transport';
import {runWithObservability,reportOutcome} from '@laoban/command-support';
import type {GlobalOptions} from '@laoban/command-support';
import {readLocalDocument,isDocumentObject} from '@laoban/config-discovery';
import type {LocalFileAccess,StructuredFileFormats} from '@laoban/config-discovery';
import {loadRuntimeConfig} from '@laoban/runtime-config';
import type {ExecutionContext,Output} from '@laoban/observability';

export interface ChangeManifest {
    readonly version:1;readonly project:string;readonly baseRevision:string|null;readonly baseSnapshot?:string;
    readonly thread:{readonly id:string;readonly title:string};
    readonly change:{readonly id:string;readonly attempt:number};
}
interface Package {readonly path:string;readonly manifest:ChangeManifest;readonly patch:Uint8Array;readonly message:string}
interface Receipt {readonly version:1;readonly manifest:ChangeManifest;readonly path:string;readonly message:string;
    readonly head:string;readonly tree:string;readonly phase:'applied'|'verified'}
const sha=(x:unknown):x is string=>typeof x==='string'&&/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(x);
const id=(x:unknown):x is string=>typeof x==='string'&&/^[a-z0-9](?:[a-z0-9-]{0,78}[a-z0-9])?$/.test(x);
const nonblank=(x:unknown):x is string=>typeof x==='string'&&x.trim().length>0&&!/[\x00-\x1f\x7f]/.test(x);
const exact=(x:unknown,keys:readonly string[]):x is Record<string,unknown>=>isDocumentObject(x)&&Object.keys(x).every(k=>keys.includes(k));
const positive=(n:unknown):n is number=>typeof n==='number'&&Number.isSafeInteger(n)&&n>0;
export function parseManifest(raw:unknown):ChangeManifest {
    if(!exact(raw,['version','project','baseRevision','baseSnapshot','thread','change'])||raw.version!==1||!nonblank(raw.project)||
       !(sha(raw.baseRevision)||raw.baseRevision===null&&nonblank(raw.baseSnapshot))||
       (raw.baseSnapshot!==undefined&&!nonblank(raw.baseSnapshot))||
       !exact(raw.thread,['id','title'])||!id(raw.thread.id)||!nonblank(raw.thread.title)||
       !exact(raw.change,['id','attempt'])||!id(raw.change.id)||!positive(raw.change.attempt))
        throw Error('Invalid change.yaml: expected version 1, project, baseRevision (or null with baseSnapshot), thread id/title and change id/attempt');
    return {version:1,project:raw.project,baseRevision:raw.baseRevision as string|null,
        ...(typeof raw.baseSnapshot==='string'?{baseSnapshot:raw.baseSnapshot}:{}),
        thread:{id:raw.thread.id,title:raw.thread.title},change:{id:raw.change.id,attempt:raw.change.attempt}};
}
const decode=(bytes:Uint8Array)=>new TextDecoder('utf-8',{fatal:true}).decode(bytes);
function message(raw:string):string {
    const result=raw.replace(/\r\n/g,'\n').trim();
    if(!result||result.length>32768||/[\x00-\x08\x0b-\x1f\x7f]/.test(result)||
       /^(Development-Thread|Change-Id|Change-Attempt):/im.test(result))
        throw Error('Invalid commit.txt: supply a non-empty commit message without reserved delivery trailers');
    return result;
}
export function commitMessage(pkg:Pick<Package,'manifest'|'message'>):string{
    const {thread,change}=pkg.manifest;
    return message(pkg.message)+'\n\nDevelopment-Thread: '+thread.id+'\nChange-Id: '+change.id+'\nChange-Attempt: '+change.attempt+'\n';
}
export function containsChange(messages:readonly string[],m:ChangeManifest):boolean {
    return messages.some(raw=>{
        const footer=raw.trim().split(/\r?\n\s*\r?\n/).at(-1)?.split(/\r?\n/)??[];
        return footer.includes('Development-Thread: '+m.thread.id)&&footer.includes('Change-Id: '+m.change.id);
    });
}
interface Member {readonly path:string;readonly bytes:Uint8Array}
export function parsePackage(path:string,files:readonly Member[],parse:(file:string,bytes:Uint8Array)=>unknown):Package|undefined{
    if(!files.some(f=>f.path==='change.yaml'))return undefined; // ordinary review ZIP
    if(files.length!==3||new Set(files.map(f=>f.path)).size!==3||!['change.yaml','change.patch','commit.txt'].every(n=>files.some(f=>f.path===n)))
        throw Error('Delivery ZIP must contain exactly change.yaml, change.patch and commit.txt');
    const bytes=(name:string)=>files.find(f=>f.path===name)!.bytes;
    const patch=bytes('change.patch');
    if(!patch.length)throw Error('Empty change.patch');
    return {path,manifest:parseManifest(parse(path+':change.yaml',bytes('change.yaml'))),patch,message:message(decode(bytes('commit.txt')))};
}

export interface PatchAccess {
    root(directory:string):Promise<string>;defaultDirectory():string;directory(root:string,path:string):string;
    read(path:string):Promise<Uint8Array>;list(directory:string,scanLimit:number):Promise<readonly string[]>;
    head(root:string):Promise<string>;status(root:string):Promise<string>;tree(root:string):Promise<string>;idle(root:string):Promise<void>;
    recent(root:string,depth:number):Promise<readonly string[]>;history(root:string,id:string):Promise<readonly string[]>;
    applyCheck(root:string,patch:Uint8Array,reverse?:boolean):Promise<string|null>;apply(root:string,patch:Uint8Array):Promise<void>;
    readReceipt(root:string):Promise<unknown>;writeReceipt(root:string,receipt:Receipt):Promise<void>;clearReceipt(root:string):Promise<void>;
    lock<T>(root:string,work:()=>Promise<T>):Promise<T>;
    commitInfo(root:string,sha:string):Promise<{parents:readonly string[];message:string}>;
    threadDelta(root:string,thread:string):Promise<{revision:string;head:string;commits:string;files:string}>;
    commitTree(root:string,sha:string):Promise<string>;discard(root:string):Promise<void>;commit(root:string,message:string):Promise<string>;tag(root:string,thread:string,sha:string):Promise<void>;threads(root:string):Promise<readonly string[]>;
}
export interface PatchServices {
    readonly patchAccess:PatchAccess;readonly hasDeliveryManifest:(file:string)=>Promise<boolean>;readonly decodeDelivery:(bytes:Uint8Array)=>readonly Member[];
    readonly configFiles:LocalFileAccess;readonly formats:StructuredFileFormats;readonly defaultWorkers:number;
    readonly cwd:()=>string;readonly output:Output;readonly error:Output;
    readonly verifyPatch:(context:ExecutionContext,root:string)=>Promise<void>;
    readonly rebaseArchive:(context:ExecutionContext,root:string)=>Promise<string>;
}
type Options={directory?:string;file?:string;json?:boolean;all?:boolean};
type Candidate={readonly path:string;readonly state:'new'|'conflict'|'committed'|'applied'|'wrong-project'|'blocked'|'present'|'invalid'|'superseded';readonly manifest?:ChangeManifest;readonly reason?:string;readonly pkg?:Package};
interface Scope {root:string;project:string;incoming:string;depth:number;scanLimit:number;head:string}
async function scope(s:PatchServices,o:Options):Promise<Scope>{
    const root=await s.patchAccess.root(o.directory??s.cwd());
    const file=s.patchAccess.directory(root,'.laoban/laoban.yaml');
    const doc=reportOutcome(await readLocalDocument(s.configFiles.readBytes,file,s.formats),s.error);
    if(!isDocumentObject(doc)||!nonblank(doc.name))throw Error('Delivery intake requires an explicit project name in '+file);
    const config=reportOutcome(await loadRuntimeConfig(s.configFiles,root,s.formats,s.defaultWorkers),s.error).patches;
    return {root,project:doc.name,incoming:config.directory?s.patchAccess.directory(root,config.directory):s.patchAccess.defaultDirectory(),
        depth:config.gitHistoryDepth,scanLimit:config.scanLimit,head:await s.patchAccess.head(root)};
}
function parseReceipt(raw:unknown):Receipt|undefined{
    if(raw===undefined)return undefined;
    if(!exact(raw,['version','manifest','path','message','head','tree','phase'])||raw.version!==1||!nonblank(raw.path)||
        typeof raw.message!=='string'||!sha(raw.head)||!sha(raw.tree)||!['applied','verified'].includes(raw.phase as string))
        throw Error('Invalid pending delivery receipt; inspect Git state before recovery');
    return {version:1,manifest:parseManifest(raw.manifest),path:raw.path,message:message(raw.message),head:raw.head,tree:raw.tree,phase:raw.phase as Receipt['phase']};
}
const reason=(e:unknown)=>e instanceof Error?e.message:String(e);
const same=(a:ChangeManifest,b:ChangeManifest)=>a.project===b.project&&a.thread.id===b.thread.id&&a.change.id===b.change.id;
const changedOnlyInIndex=(status:string)=>status.split('\0').filter(Boolean).every(e=>/^[AMDRCT]  /.test(e));
async function packageAt(s:PatchServices,path:string):Promise<Package|undefined>{
    const format=s.formats.get('yaml');if(!format)throw Error('No YAML format registered');
    return parsePackage(path,s.decodeDelivery(await s.patchAccess.read(path)),(file,b)=>reportOutcome(format.parse(file,b),()=>{}));
}
async function scan(s:PatchServices,q:Scope,o:Options):Promise<Candidate[]>{
    const a=s.patchAccess,raw=await a.readReceipt(q.root),pending=parseReceipt(raw);
    // Only acquire repository state when a recognised, relevant delivery
    // exists. An empty inbox should not walk the whole working tree.
    let status:string|undefined,recent:readonly string[]|undefined;
    const paths=o.file?[a.directory(s.cwd(),o.file)]:await a.list(q.incoming,q.scanLimit);
    const candidates:Candidate[]=[];
    for(const path of paths){
        try{
            if(!o.file&&!await s.hasDeliveryManifest(path))continue;
            const p=await packageAt(s,path);
            if(!p){if(o.file)candidates.push({path,state:'invalid',reason:'Not a delivery ZIP'});continue;}
            const m=p.manifest,base={path,manifest:m,pkg:p};
            if(m.project!==q.project){candidates.push({...base,state:'wrong-project'});continue;}
            recent??=await a.recent(q.root,q.depth);
            if(containsChange(recent,m)||containsChange(await a.history(q.root,m.change.id),m)){
                candidates.push({...base,state:'committed'});continue;
            }
            if(pending){candidates.push({...base,state:same(pending.manifest,m)&&pending.manifest.change.attempt===m.change.attempt?'applied':'blocked',
                reason:'A delivery is pending; use patch verify or patch commit'});continue;}
            status??=await a.status(q.root);
            if(status){candidates.push({...base,state:'blocked',reason:'Working tree or index is not clean'});continue;}
            const problem=await a.applyCheck(q.root,p.patch);
            if(!problem)candidates.push({...base,state:'new'});
            else if(!await a.applyCheck(q.root,p.patch,true))candidates.push({...base,state:'present',reason:'Changes appear present without delivery metadata; inspect manually'});
            else candidates.push({...base,state:'conflict',reason:problem});
        }catch(e){candidates.push({path,state:'invalid',reason:reason(e)});}
    }
    // A rebase supersedes earlier attempts, but never choose between two
    // different packages with the same highest attempt automatically.
    return candidates.map(c=>c.manifest&&['new','conflict'].includes(c.state)&&candidates.some(other=>
        other.manifest&&same(c.manifest!,other.manifest)&&other.manifest.change.attempt>c.manifest!.change.attempt&&['new','conflict','present'].includes(other.state))
        ?{...c,state:'superseded'}:c);
}
function relevant(rows:readonly Candidate[],o:Options){
    return o.file||o.all?rows:rows.filter(r=>!['committed','wrong-project','superseded'].includes(r.state));
}
function show(s:PatchServices,rows:readonly Candidate[]){
    const view=rows.map(({pkg,...row})=>row);
    if(!view.length)s.output('No actionable delivery packages found\n');
    for(const row of view)s.output(row.state.toUpperCase()+' '+(row.manifest?row.manifest.thread.id+'/'+row.manifest.change.id+' #'+row.manifest.change.attempt+' ':'')+row.path+
        (row.reason?'\n  '+row.reason.replace(/\n/g,'\n  '):'')+'\n');
}
async function assertPending(s:PatchServices,q:Scope,r:Receipt){
    const a=s.patchAccess;await a.idle(q.root);
    if(r.manifest.project!==q.project||r.head!==await a.head(q.root)||r.tree!==await a.tree(q.root)||
        !changedOnlyInIndex(await a.status(q.root)))throw Error('Pending delivery no longer matches HEAD, staged tree, or working tree; commit refused');
}
async function verify(s:PatchServices,c:ExecutionContext,q:Scope,r:Receipt){
    await assertPending(s,q,r);
    const a=s.patchAccess;await a.writeReceipt(q.root,{...r,phase:'applied'});
    await s.verifyPatch(c,q.root);
    await assertPending(s,q,r);
    await a.writeReceipt(q.root,{...r,phase:'verified'});
    s.output('Delivery verified; run laoban patch commit\n');
}
async function receive(s:PatchServices,c:ExecutionContext,q:Scope,o:Options){
    const a=s.patchAccess;
    await a.idle(q.root);
    if(await a.readReceipt(q.root)!==undefined)throw Error('A delivery is pending; use patch verify or patch commit');
    if(await a.status(q.root))throw Error('Working tree or index is not clean; no delivery applied');
    const rows=await scan(s,q,o),eligible=rows.filter(r=>r.state==='new'||r.state==='conflict');
    if(eligible.length!==1){show(s,relevant(rows,o));throw Error(eligible.length?'Multiple deliveries; select one with --file':'No eligible delivery');}
    const row=eligible[0]!,p=row.pkg!;
    if(row.state==='conflict'){
        show(s,[row]);
        const path=await s.rebaseArchive(c,q.root);
        s.output('Request rebase: '+p.manifest.thread.id+'/'+p.manifest.change.id+' (attempt '+p.manifest.change.attempt+')\nCurrent Git SHA: '+await a.head(q.root)+'\nReview archive: '+path+'\n');
        throw Error('Patch does not apply; working tree unchanged');
    }
    if(q.head!==await a.head(q.root)||await a.status(q.root))throw Error('Repository changed during delivery inspection');
    if(p.manifest.baseRevision!==q.head)s.output('Delivery baseline differs or is unknown; patch applicability checked against '+q.head+'\n');
    await a.apply(q.root,p.patch);
    const tree=await a.tree(q.root);
    if(tree===await a.commitTree(q.root,q.head))throw Error('Delivery produced no staged change');
    const r:Receipt={version:1,manifest:p.manifest,path:p.path,message:p.message,head:q.head,tree,phase:'applied'};
    await a.writeReceipt(q.root,r);
    s.output('Applied '+p.manifest.thread.id+'/'+p.manifest.change.id+'\n');
    await verify(s,c,q,r);
}
async function pending(s:PatchServices,c:ExecutionContext,q:Scope,action:'verify'|'commit'|'discard'){
    const a=s.patchAccess,r=parseReceipt(await a.readReceipt(q.root));
    if(!r)throw Error('No pending delivery');
    if(action==='verify')return verify(s,c,q,r);
    if(action==='discard'){
        await assertPending(s,q,r);
        await a.discard(q.root);
        await a.clearReceipt(q.root);
        s.output('Discarded only the pending delivery; HEAD unchanged\n');return;
    }
    if(r.phase!=='verified')throw Error('Delivery has not passed verification');
    let committed=await a.head(q.root);
    if(committed===r.head){
        await assertPending(s,q,r);
        if(containsChange(await a.history(q.root,r.manifest.change.id),r.manifest))throw Error('Delivery already integrated');
        committed=await a.commit(q.root,commitMessage(r));
    }else await a.idle(q.root); // recover only the exact direct child created by this delivery
    const info=await a.commitInfo(q.root,committed);
    if(info.parents.length!==1||info.parents[0]!==r.head||info.message.trim()!==commitMessage(r).trim())throw Error('HEAD is not the exact pending delivery commit; inspect before advancing thread');
    // Git hooks may have changed the index; never advance the thread to a
    // revision other than the exact verified tree.
    if(await a.commitTree(q.root,committed)!==r.tree||await a.tree(q.root)!==r.tree||await a.status(q.root))throw Error('Commit completed at '+committed+' but workspace/index changed; inspect before advancing thread');
    await a.tag(q.root,r.manifest.thread.id,committed);
    await a.clearReceipt(q.root);
    s.output('Committed '+committed+'\nThread: laoban/thread/'+r.manifest.thread.id+'\n');
}
export function registerPatchCommands<C>(cli:CliTypeclass<C>,root:C,s:PatchServices){
    const parent=cli.command(root,'patch');cli.description(parent,'Receive and verify AI change deliveries');
    registerCommand(cli,parent,{name:'thread',description:'Inspect changes to integration history since the thread last delivered',
        arguments:[{syntax:'<id>',description:'Development thread ID'}],options:[{flags:'--directory <path>',description:'Directory within the target Git project'}],
        action:async([thread]:[string],o:Options)=>runWithObservability(cli.options<GlobalOptions>(root),s.output,async()=>{
            if(!id(thread))throw Error('Invalid development thread ID');
            const q=await scope(s,o),d=await s.patchAccess.threadDelta(q.root,thread);
            s.output('Thread: '+thread+'\nLast delivery: '+d.revision+'\nHEAD: '+d.head+'\n'+(d.commits||'No intervening commits\n')+d.files);
        })});
    for(const name of ['status','receive','verify','commit','discard','threads'] as const){
        registerCommand(cli,parent,{name,description:{status:'Inspect incoming and pending deliveries',receive:'Apply one delivery and run check, or make a rebase archive',verify:'Retry the pending delivery check',commit:'Commit the verified delivery and advance its thread',discard:'Discard the unmodified pending delivery',threads:'List integrated development threads'}[name],
            options:[{flags:'--directory <path>',description:'Directory within the target Git project'},
                ...(['status','receive'].includes(name)?[{flags:'--file <path>',description:'Explicit delivery ZIP'}]:[]),
                ...(name==='status'?[{flags:'--json',description:'Emit structured delivery states'},{flags:'--all',description:'Include integrated, superseded and other-project deliveries in the scan window'}]:[])],
            action:async(_args:[],o:Options)=>runWithObservability(cli.options<GlobalOptions>(root),s.output,async c=>{
                const q=await scope(s,o);
                if(name==='status'){
                    const rows=relevant(await scan(s,q,o),o),r=parseReceipt(await s.patchAccess.readReceipt(q.root));
                    if(o.json)s.output(JSON.stringify({project:q.project,revision:q.head,pending:r?{manifest:r.manifest,path:r.path,phase:r.phase}:null,deliveries:rows.map(({pkg,...row})=>row)},null,2)+'\n');
                    else {show(s,rows);if(r)s.output('Pending: '+r.manifest.thread.id+'/'+r.manifest.change.id+' ('+r.phase+')\n');}
                }else if(name==='threads'){const threads=await s.patchAccess.threads(q.root);s.output(threads.length?threads.join('\n')+'\n':'No development threads\n');}
                else await s.patchAccess.lock(q.root,()=>name==='receive'?receive(s,c,q,o):pending(s,c,q,name));
            })});
    }
}
