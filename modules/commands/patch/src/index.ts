import {registerCommand} from '@laoban/cli-transport';
import type {CliTypeclass} from '@laoban/cli-transport';
import {runWithObservability,reportOutcome} from '@laoban/command-support';
import type {GlobalOptions,ClipboardWriter} from '@laoban/command-support';
import {readLocalDocument,isDocumentObject} from '@laoban/config-discovery';
import type {LocalFileAccess,StructuredFileFormats} from '@laoban/config-discovery';
import {loadRuntimeConfig} from '@laoban/runtime-config';
import type {ExecutionContext,Output} from '@laoban/observability';
import type {ScriptInvocationEvidence} from '@laoban/command-script';
import type {SessionHistoryRecord} from '@laoban/session';
import {historyTable,compileSessionQuery} from '@laoban/command-history';
import {verificationEvidence,rebaseEvidence,unresolvedVerification} from './attention';
import type {VerificationState} from './attention';
import {loadTaskInit,taskHandover,taskId} from './task-init';
import {taskPatches,resolutionActivities,logicalKey,resolutionLinks,resolutionSummary} from './task-activity';
import type {ResolutionResult,ResolutionActivity,ResolutionReference,ResolutionLink} from './task-activity';
import {attentionActions,actionHeadings,canResolve,nextAction,itemTask} from './attention-actions';
import {recentRecoveries,recoveryStatus} from './recent-recoveries';

export interface ChangeManifest {
    readonly version:1;readonly project:string;readonly baseRevision:string|null;readonly baseSnapshot?:string;
    readonly thread:{readonly id:string;readonly title:string};
    readonly change:{readonly id:string;readonly attempt:number};
    readonly supersedes?:readonly string[];
    readonly resolves?:readonly ResolutionReference[];
}
interface Package {readonly path:string;readonly manifest:ChangeManifest;readonly patch:Uint8Array;readonly message:string}
interface Receipt {readonly version:1;readonly manifest:ChangeManifest;readonly path:string;readonly message:string;
    readonly head:string;readonly tree:string;readonly phase:'applied'|'verified'}
const sha=(x:unknown):x is string=>typeof x==='string'&&/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(x);
const id=(x:unknown):x is string=>typeof x==='string'&&/^[a-z0-9](?:[a-z0-9-]{0,78}[a-z0-9])?$/.test(x);
const nonblank=(x:unknown):x is string=>typeof x==='string'&&x.trim().length>0&&!/[\x00-\x1f\x7f]/.test(x);
const exact=(x:unknown,keys:readonly string[]):x is Record<string,unknown>=>isDocumentObject(x)&&Object.keys(x).every(k=>keys.includes(k));
const positive=(n:unknown):n is number=>typeof n==='number'&&Number.isSafeInteger(n)&&n>0;
const changeKey=(m:ChangeManifest)=>m.thread.id+'/'+m.change.id;
const validChangeKey=(key:unknown):key is string=>typeof key==='string'&&key.split('/').length===2&&key.split('/').every(id);
export function parseManifest(raw:unknown):ChangeManifest {
    if(!exact(raw,['version','project','baseRevision','baseSnapshot','thread','change','supersedes','resolves'])||raw.version!==1||!nonblank(raw.project)||
       !(sha(raw.baseRevision)||raw.baseRevision===null&&nonblank(raw.baseSnapshot))||
       (raw.baseSnapshot!==undefined&&!nonblank(raw.baseSnapshot))||
       !exact(raw.thread,['id','title'])||!id(raw.thread.id)||!nonblank(raw.thread.title)||
       !exact(raw.change,['id','attempt'])||!id(raw.change.id)||!positive(raw.change.attempt))
        throw Error('Invalid change.yaml: expected version 1, project, baseRevision (or null with baseSnapshot), thread id/title and change id/attempt');
    const supersedes=raw.supersedes;
    if(supersedes!==undefined&&(!Array.isArray(supersedes)||!supersedes.every(validChangeKey)||
        new Set(supersedes).size!==supersedes.length||supersedes.includes(raw.thread.id+'/'+raw.change.id)))
        throw Error('Invalid change.yaml supersedes: expected unique thread/change IDs, excluding this change');
    const sessionId=(x:unknown):x is string=>typeof x==='string'&&/^\d{4}-\d{2}-\d{2}-\d+-[a-z0-9-]+$/.test(x);
    const reference=(x:unknown):x is ResolutionReference=>exact(x,['number','session','key'])&&positive(x.number)&&sessionId(x.session)&&
        (validChangeKey(x.key)||typeof x.key==='string'&&x.key.startsWith('session:')&&sessionId(x.key.slice(8)));
    const resolves=raw.resolves;
    if(resolves!==undefined&&(!Array.isArray(resolves)||!resolves.every(reference)||new Set(resolves.map(r=>r.session)).size!==resolves.length))
        throw Error('Invalid change.yaml resolves: expected unique failed-session references with number, session and key');
    return {version:1,project:raw.project,baseRevision:raw.baseRevision as string|null,
        ...(typeof raw.baseSnapshot==='string'?{baseSnapshot:raw.baseSnapshot}:{}),
        thread:{id:raw.thread.id,title:raw.thread.title},change:{id:raw.change.id,attempt:raw.change.attempt},
        ...(Array.isArray(supersedes)?{supersedes:[...supersedes].sort()}: {}),
        ...(Array.isArray(resolves)?{resolves:[...resolves].sort((a,b)=>a.session.localeCompare(b.session)).map(r=>({number:r.number,session:r.session,key:r.key}))}:{})};
}
const decode=(bytes:Uint8Array)=>new TextDecoder('utf-8',{fatal:true}).decode(bytes);
function message(raw:string):string {
    const result=raw.replace(/\r\n/g,'\n').trim();
    if(!result||result.length>32768||/[\x00-\x08\x0b-\x1f\x7f]/.test(result)||
       /^[ \t]*(Development-Thread|Change-Id|Change-Attempt|Supersedes|Resolves):/im.test(result))
        throw Error('Invalid commit.txt: supply a non-empty commit message without reserved delivery trailers');
    return result;
}
export function commitMessage(pkg:Pick<Package,'manifest'|'message'>):string{
    const {thread,change}=pkg.manifest;
    return message(pkg.message)+'\n\nDevelopment-Thread: '+thread.id+'\nChange-Id: '+change.id+'\nChange-Attempt: '+change.attempt+'\n'+
        (pkg.manifest.supersedes??[]).map(key=>'Supersedes: '+key+'\n').join('')+
        (pkg.manifest.resolves??[]).map(r=>'Resolves: '+r.number+' '+r.session+' '+r.key+'\n').join('');
}
const commitTrailers=(raw:string)=>raw.trim().split(/\r?\n\s*\r?\n/).at(-1)?.split(/\r?\n/)??[];
export function containsChange(messages:readonly string[],m:ChangeManifest):boolean {
    return messages.some(raw=>{
        const footer=commitTrailers(raw);
        return footer.includes('Development-Thread: '+m.thread.id)&&footer.includes('Change-Id: '+m.change.id);
    });
}
// Supersession is explicit delivery metadata, not a subject/body match.
// It names a logical change (all attempts) in this repository's project.
export function containsSupersession(messages:readonly string[],m:ChangeManifest):boolean {
    return messages.some(raw=>{
        const footer=commitTrailers(raw);
        const trailer=(name:string)=>{
            const lines=footer.filter(line=>line.startsWith(name+': '));
            return lines.length===1?lines[0]!.slice(name.length+2):undefined;
        };
        const thread=trailer('Development-Thread'),change=trailer('Change-Id'),attempt=trailer('Change-Attempt');
        return id(thread)&&id(change)&&typeof attempt==='string'&&/^[1-9]\d*$/.test(attempt)&&positive(Number(attempt))&&
            thread+'/'+change!==changeKey(m)&&footer.includes('Supersedes: '+changeKey(m));
    });
}
interface Member {readonly path:string;readonly bytes:Uint8Array}
export interface Handover {readonly members:readonly Member[];readonly sessionId?:string}
export function parsePackage(path:string,files:readonly Member[],parse:(file:string,bytes:Uint8Array)=>unknown):Package|undefined{
    if(!files.some(f=>f.path==='change.yaml'))return undefined; // ordinary review ZIP
    if(files.length!==3||new Set(files.map(f=>f.path)).size!==3||!['change.yaml','change.patch','commit.txt'].every(n=>files.some(f=>f.path===n)))
        throw Error('Delivery ZIP must contain exactly change.yaml, change.patch and commit.txt');
    const bytes=(name:string)=>files.find(f=>f.path===name)!.bytes;
    const patch=bytes('change.patch');
    if(!patch.length)throw Error('Empty change.patch');
    return {path,manifest:parseManifest(parse(path+':change.yaml',bytes('change.yaml'))),patch,message:message(decode(bytes('commit.txt')))};
}

export type ThreeWayPatch = {readonly alreadyPresent?:readonly string[]} & (
    | {readonly kind:'merged';readonly patch:Uint8Array;readonly tree:string}
    | {readonly kind:'unchanged'}
    | {readonly kind:'failed';readonly problem:string;readonly conflicts:readonly string[]});
interface GitEntry {readonly revision:string;readonly message:string}
export interface PatchAccess {
    root(directory:string):Promise<string>;fileName(path:string):string;defaultDirectory():string;directory(root:string,path:string):string;
    read(path:string):Promise<Uint8Array>;list(directory:string,scanLimit:number):Promise<readonly string[]>;
    head(root:string):Promise<string>;status(root:string):Promise<string>;tree(root:string):Promise<string>;idle(root:string):Promise<void>;
    recent(root:string,depth:number):Promise<readonly GitEntry[]>;history(root:string,id:string,thread?:string):Promise<readonly GitEntry[]>;
    patchId(root:string,patch:Uint8Array):Promise<string|undefined>;recentPatchIds(root:string,depth:number):Promise<readonly {patchId:string;revision:string}[]>;
    applyCheck(root:string,patch:Uint8Array,reverse?:boolean):Promise<string|null>;apply(root:string,patch:Uint8Array):Promise<void>;
    mergePatch(root:string,revision:string,patch:Uint8Array):Promise<ThreeWayPatch>;
    readThreads(root:string):Promise<unknown>;writeThreads(root:string,data:ThreadRegistry):Promise<void>;
    readReceipt(root:string):Promise<unknown>;writeReceipt(root:string,receipt:Receipt):Promise<void>;clearReceipt(root:string):Promise<void>;
    lock<T>(root:string,work:()=>Promise<T>):Promise<T>;
    recordCheck(root:string,revision:string,state:CheckState):Promise<void>;
    verificationState(root:string,revision:string):Promise<CheckState|undefined>;
    isAncestor(root:string,ancestor:string,descendant:string):Promise<boolean>;
    commitInfo(root:string,sha:string):Promise<{parents:readonly string[];message:string}>;
    threadDelta(root:string,thread:string):Promise<{revision:string;head:string;commits:string;files:string}>;
    commitTree(root:string,sha:string):Promise<string>;discard(root:string):Promise<void>;commit(root:string,message:string):Promise<string>;tag(root:string,thread:string,sha:string):Promise<void>;threads(root:string):Promise<readonly string[]>;
}
export type DeliveryPhase='integrating'|'rebase handover'|'check queued'|'check running'|'check offered'|'check failed — handover';
export interface DeliveryResult {
    phase?:DeliveryPhase;worker?:string;patchNumber?:number;
    filename?:string;revision?:string;patchCheck?:boolean;check?:boolean;headMoved?:boolean;workerRevision?:string;workerDispatch?:boolean;
    manifest?:ChangeManifest;archive?:string;subject?:string;failureReport?:string;integration?:'direct'|'three-way';
}
export type DeliveryAction='receive'|'verify'|'commit';
export interface DeliverySession {readonly id:string;readonly rootCommand:string;update?():Promise<void>}
export interface DeliveryHistoryRecord extends SessionHistoryRecord {readonly liveDelivery?:Record<string,unknown>}
export interface PatchServices {
    readonly patchAccess:PatchAccess;readonly hasDeliveryManifest:(file:string)=>Promise<boolean>;readonly decodeDelivery:(bytes:Uint8Array)=>readonly Member[];
    readonly configFiles:LocalFileAccess;readonly formats:StructuredFileFormats;readonly defaultWorkers:number;
    readonly cwd:()=>string;readonly output:Output;readonly error:Output;
    readonly verifyPatch:(context:ExecutionContext,root:string,onSession:(id:string)=>void,parentSession:DeliverySession,failureContext?:ScriptInvocationEvidence,forceWorker?:boolean)=>Promise<void>;
    readonly recordDelivery:(root:string,action:DeliveryAction,result:DeliveryResult,work:(session:DeliverySession)=>Promise<void>)=>Promise<void>;
    readonly copyToClipboard?:ClipboardWriter;
    readonly recordResolution:(root:string,result:ResolutionResult,work:(session:string)=>Promise<void>)=>Promise<void>;
    readonly readDeliverySessions:(root:string)=>Promise<readonly DeliveryHistoryRecord[]>;
    readonly deliveryHistory:(root:string,options:{all?:boolean;last?:string;failed?:boolean;json?:boolean},project:string)=>Promise<string>;
    readonly rebaseArchive:(context:ExecutionContext,root:string,handover?:Handover)=>Promise<string>;
}
type Options={directory?:string;file?:string;json?:boolean;all?:boolean;full?:boolean;last?:string;failed?:boolean};
type Candidate={readonly path:string;readonly state:'new'|'conflict'|'committed'|'applied'|'wrong-project'|'blocked'|'present'|'invalid'|'superseded'|'closed-thread'|'already-applied'|'likely-applied';readonly subject?:string;readonly matchedCommit?:{readonly revision:string;readonly subject:string;readonly evidence:'delivery-id'|'patch-id'|'subject'|'supersedes'};readonly threadState?:'active'|'unknown'|'closed';readonly manifest?:ChangeManifest;readonly reason?:string;readonly pkg?:Package;readonly merged?:Extract<ThreeWayPatch,{kind:'merged'}>;readonly conflicts?:readonly string[];readonly alreadyPresent?:readonly string[]};
interface Scope {root:string;project:string;incoming:string;depth:number;scanLimit:number;head:string;dispatch:boolean}
async function scope(s:PatchServices,o:Options):Promise<Scope>{
    const root=await s.patchAccess.root(o.directory??s.cwd());
    const file=s.patchAccess.directory(root,'.laoban/laoban.yaml');
    const doc=reportOutcome(await readLocalDocument(s.configFiles.paths,s.configFiles.readBytes,file,s.formats),s.error);
    if(!isDocumentObject(doc)||!nonblank(doc.name))throw Error('Delivery intake requires an explicit project name in '+file);
    const runtime=reportOutcome(await loadRuntimeConfig(s.configFiles,root,s.formats,s.defaultWorkers),s.error),config=runtime.patches;
    return {root,project:doc.name,incoming:config.directory?s.patchAccess.directory(root,config.directory):s.patchAccess.defaultDirectory(),
        depth:config.gitHistoryDepth,scanLimit:config.scanLimit,head:await s.patchAccess.head(root),dispatch:runtime.workers.dispatch};
}
function parseReceipt(raw:unknown):Receipt|undefined{
    if(raw===undefined)return undefined;
    if(!exact(raw,['version','manifest','path','message','head','tree','phase'])||raw.version!==1||!nonblank(raw.path)||
        typeof raw.message!=='string'||!sha(raw.head)||!sha(raw.tree)||!['applied','verified'].includes(raw.phase as string))
        throw Error('Invalid pending delivery receipt; inspect Git state before recovery');
    return {version:1,manifest:parseManifest(raw.manifest),path:raw.path,message:message(raw.message),head:raw.head,tree:raw.tree,phase:raw.phase as Receipt['phase']};
}
type CheckState='pending'|'passed'|'failed'|'inconclusive';
interface ThreadRecord {readonly id:string;readonly title:string;readonly state:'active'|'closed';readonly deliveryFile?:string;readonly check?:{readonly revision:string;readonly state:CheckState}}
interface ThreadRegistry {readonly version:1;readonly threads:readonly ThreadRecord[]}
interface ThreadView extends ThreadRecord {readonly revision?:string}
function parseThreads(raw:unknown):ThreadRegistry {
    if(raw===undefined)return {version:1,threads:[]};
    if(!exact(raw,['version','threads'])||raw.version!==1||!Array.isArray(raw.threads))throw Error('Invalid local development-thread registry');
    const entries:ThreadRecord[]=[],seen=new Set<string>();
    for(const t of raw.threads){
        if(!exact(t,['id','title','state','check','deliveryFile'])||!id(t.id)||!nonblank(t.title)||(t.deliveryFile!==undefined&&!nonblank(t.deliveryFile))||(t.state!=='active'&&t.state!=='closed')||seen.has(t.id))throw Error('Invalid local development-thread record');
        const check=t.check;
        if(check!==undefined&&(!exact(check,['revision','state'])||!sha(check.revision)||!['pending','passed','failed','inconclusive'].includes(check.state as string)))throw Error('Invalid thread verification record');
        seen.add(t.id);entries.push({id:t.id,title:t.title,state:t.state,...(typeof t.deliveryFile==='string'?{deliveryFile:t.deliveryFile}:{}),...(check?{check:check as NonNullable<ThreadRecord['check']>}:{})});
    }
    return {version:1,threads:entries};
}
async function threadViews(a:PatchAccess,root:string):Promise<ThreadView[]> {
    const registry=parseThreads(await a.readThreads(root)),tags=await a.threads(root),views=new Map<string,ThreadView>();
    for(const line of tags){const [thread,revision]=line.split('\t');if(id(thread)&&sha(revision))views.set(thread,{id:thread,title:thread,state:'active',revision});}
    for(const t of registry.threads)views.set(t.id,{...t,...(views.get(t.id)?.revision?{revision:views.get(t.id)!.revision}:{})});
    return Promise.all([...views.values()].sort((a,b)=>a.id.localeCompare(b.id)).map(async t=>{
        if(!t.check)return t;
        const state=await a.verificationState(root,t.check.revision);
        return state?{...t,check:{revision:t.check.revision,state}}:t;
    }));
}
async function saveThread(a:PatchAccess,root:string,record:ThreadRecord){
    const registry=parseThreads(await a.readThreads(root));
    await a.writeThreads(root,{version:1,threads:[...registry.threads.filter(t=>t.id!==record.id),record]});
}
async function changeThread(s:PatchServices,q:Scope,thread:string,action:'start'|'close'|'reopen',title?:string){
    if(!id(thread)||title!==undefined&&!nonblank(title))throw Error('Invalid development thread ID or title');
    const a=s.patchAccess,existing=(await threadViews(a,q.root)).find(t=>t.id===thread);
    if(action==='start'&&existing)throw Error('Thread already exists; use patch thread reopen if closed');
    if(action!=='start'&&!existing)throw Error('Unknown development thread: '+thread);
    const next:ThreadRecord={id:thread,title:title??existing?.title??thread,state:action==='close'?'closed':'active',...(existing?.check?{check:existing.check}:{}),...(existing?.deliveryFile?{deliveryFile:existing.deliveryFile}:{})};
    await saveThread(a,q.root,next);s.output('Thread '+thread+': '+next.state+'\n');
}
const subject=(text:string)=>text.trim().split(/\r?\n/)[0]??'';
const normalSubject=(text:string)=>subject(text).toLowerCase().replace(/^[a-z]+(?:\([^)]*\))?!?:\s*/, '').replace(/\s+/g,' ').trim();
const hasDeliveryTrailers=(text:string)=>/^Development-Thread:/im.test(text)||/^Change-Id:/im.test(text);
const reason=(e:unknown)=>e instanceof Error?e.message:String(e);
const same=(a:ChangeManifest,b:ChangeManifest)=>a.project===b.project&&a.thread.id===b.thread.id&&a.change.id===b.change.id;
const changedOnlyInIndex=(status:string)=>status.split('\0').filter(Boolean).every(e=>/^[AMDRCT]  /.test(e));
async function packageAt(s:PatchServices,path:string):Promise<Package|undefined>{
    const format=s.formats.get('yaml');if(!format)throw Error('No YAML format registered');
    return parsePackage(path,s.decodeDelivery(await s.patchAccess.read(path)),(file,b)=>reportOutcome(format.parse(file,b),()=>{}));
}
type Discovered={readonly path:string;readonly pkg?:Package;readonly reason?:string};
async function discover(s:PatchServices,q:Scope,o:Options):Promise<Discovered[]>{
    const a=s.patchAccess,paths=o.file?[a.directory(s.cwd(),o.file)]:await a.list(q.incoming,q.scanLimit);
    const found:Discovered[]=[];
    for(const path of paths){
        try{
            if(!o.file&&!await s.hasDeliveryManifest(path))continue;
            const pkg=await packageAt(s,path);
            if(pkg)found.push({path,pkg});else if(o.file)found.push({path,reason:'Not a delivery ZIP'});
        }catch(e){found.push({path,reason:reason(e)});}
    }
    return found;
}
async function scan(s:PatchServices,q:Scope,o:Options,found?:readonly Discovered[]):Promise<Candidate[]>{
    const a=s.patchAccess,raw=await a.readReceipt(q.root),pending=parseReceipt(raw);
    // Only acquire repository state when a recognised, relevant delivery
    // exists. An empty inbox should not walk the whole working tree.
    let status:string|undefined,recent:readonly GitEntry[]|undefined,threads:ThreadView[]|undefined,patchIds:readonly {patchId:string;revision:string}[]|undefined;
    const candidates:Candidate[]=[];
    for(const {path,pkg:p,reason:invalid} of found??await discover(s,q,o)){
        try{
            if(!p){candidates.push({path,state:'invalid',reason:invalid??'Invalid delivery'});continue;}
            const m=p.manifest,base={path,manifest:m,pkg:p,subject:subject(p.message)};
            if(m.project!==q.project){candidates.push({...base,state:'wrong-project'});continue;}
            recent??=await a.recent(q.root,q.depth);
            const match=(entries:readonly GitEntry[])=>{
                const integrated=entries.find(entry=>containsChange([entry.message],m));
                if(integrated)return {...base,state:'committed' as const,matchedCommit:{revision:integrated.revision,subject:subject(integrated.message),evidence:'delivery-id' as const}};
                const replacement=entries.find(entry=>containsSupersession([entry.message],m));
                if(replacement)return {...base,state:'superseded' as const,reason:'Superseded by an integrated delivery',matchedCommit:{revision:replacement.revision,subject:subject(replacement.message),evidence:'supersedes' as const}};
                return undefined;
            };
            const historical=match(recent)??match(await a.history(q.root,m.change.id,m.thread.id));
            if(historical){candidates.push(historical);continue;}
            threads??=await threadViews(a,q.root);
            const threadState:NonNullable<Candidate['threadState']>=threads.find(t=>t.id===m.thread.id)?.state??'unknown';
            const delivery={...base,threadState};
            if(threadState==='closed'){candidates.push({...delivery,state:'closed-thread',reason:'Thread is closed; use patch thread reopen '+m.thread.id});continue;}
            if(pending){candidates.push({...delivery,state:same(pending.manifest,m)&&pending.manifest.change.attempt===m.change.attempt?'applied':'blocked',
                reason:'An interrupted delivery is pending; use patch receive to recover' });continue;}
            status??=await a.status(q.root);
            if(status){candidates.push({...delivery,state:'blocked',reason:'Working tree or index is not clean'});continue;}
            const problem=await a.applyCheck(q.root,p.patch);
            if(!problem){candidates.push({...delivery,state:'new'});continue;}
            // Legacy/manual commits have no delivery trailers. A stable patch ID
            // is stronger than a subject; matching a subject alone is a diagnosis,
            // not proof that precisely the same change was integrated.
            let matched:GitEntry|undefined;
            try{
                const fingerprint=await a.patchId(q.root,p.patch);
                if(fingerprint){patchIds??=await a.recentPatchIds(q.root,q.depth);const hit=patchIds.find(x=>x.patchId===fingerprint&&recent!.some(r=>r.revision===x.revision));matched=recent.find(r=>r.revision===hit?.revision);}
            }catch{/* History fingerprint is optional; applicability still decides. */}
            if(matched){candidates.push({...delivery,state:'already-applied',matchedCommit:{revision:matched.revision,subject:subject(matched.message),evidence:'patch-id'}});continue;}
            const intendedSubject=normalSubject(p.message);
            const named=recent.filter(entry=>intendedSubject&&!hasDeliveryTrailers(entry.message)&&normalSubject(entry.message)===intendedSubject);
            if(named.length===1){const entry=named[0]!;candidates.push({...delivery,state:'likely-applied',matchedCommit:{revision:entry.revision,subject:subject(entry.message),evidence:'subject'},reason:'Recent commit has the same subject; inspect before requesting a rebase\n'+problem});continue;}
            if(!await a.applyCheck(q.root,p.patch,true))candidates.push({...delivery,state:'present',reason:'Changes appear present without delivery metadata; inspect manually'});
            else {
                const merged=await a.mergePatch(q.root,q.head,p.patch);
                const evidence=merged.alreadyPresent?.length?{alreadyPresent:merged.alreadyPresent}:{};
                if(merged.kind==='merged')candidates.push({...delivery,...evidence,state:'new',merged,reason:'Concurrent changes can be merged automatically'});
                else if(merged.kind==='unchanged')candidates.push({...delivery,...evidence,state:'present',reason:'Three-way merge produces no change; inspect manually'});
                else candidates.push({...delivery,...evidence,state:'conflict',conflicts:merged.conflicts,reason:(merged.alreadyPresent?.length?'':problem+'\n')+'Three-way merge: '+merged.problem+
                    (merged.alreadyPresent?.length?'\nAlready present (not conflicts): '+merged.alreadyPresent.join(', '):'')});
            }
        }catch(e){candidates.push({path,state:'invalid',reason:reason(e)});}
    }
    // A rebase supersedes earlier attempts, but never choose between two
    // different packages with the same highest attempt automatically.
    return candidates.map(c=>c.manifest&&['new','conflict'].includes(c.state)&&candidates.some(other=>
        other.manifest&&same(c.manifest!,other.manifest)&&other.manifest.change.attempt>c.manifest!.change.attempt&&['new','conflict','present','already-applied','likely-applied'].includes(other.state))
        ?{...c,state:'superseded'}:c);
}
function relevant(rows:readonly Candidate[],o:Options){
    return o.file||o.all?rows:rows.filter(r=>!['committed','wrong-project','superseded'].includes(r.state));
}
function show(s:PatchServices,rows:readonly Candidate[],o:Options){
    if(!rows.length)s.output('No actionable delivery packages found\n');
    for(const row of rows){
        const label=row.state==='already-applied'?'ALREADY APPLIED':row.state==='likely-applied'?'LIKELY ALREADY APPLIED':row.state.toUpperCase();
        s.output(label+'  '+s.patchAccess.fileName(row.path)+'\n');
        if(row.subject)s.output('  Commit: '+row.subject+'\n');
        if(row.alreadyPresent?.length)s.output('  Already present: '+row.alreadyPresent.length+' file(s)\n');
        if(row.matchedCommit)s.output('  Existing commit: '+row.matchedCommit.revision.slice(0,12)+' '+row.matchedCommit.subject+(row.matchedCommit.evidence==='subject'?' (subject match; not proven)':'')+'\n');
        if(o.full){
            s.output('  File: '+row.path+'\n');
            if(row.manifest){s.output('  Thread: '+row.manifest.thread.id+'/'+row.manifest.change.id+' #'+row.manifest.change.attempt+'\n');if(row.manifest.supersedes?.length)s.output('  Supersedes: '+row.manifest.supersedes.join(', ')+'\n');}
            if(row.alreadyPresent?.length)s.output('  '+row.alreadyPresent.join('\n  ')+'\n');
            if(row.reason)s.output('  '+row.reason.replace(/\n/g,'\n  ')+'\n');
        }else if(row.reason&&row.state!=='conflict'&&row.state!=='likely-applied')s.output('  '+row.reason.split(/\r?\n/)[0]+'\n');
    }
}
async function assertPending(s:PatchServices,q:Scope,r:Receipt){
    const a=s.patchAccess;await a.idle(q.root);
    if(r.manifest.project!==q.project||r.head!==await a.head(q.root)||r.tree!==await a.tree(q.root)||
        !changedOnlyInIndex(await a.status(q.root)))throw Error('Pending delivery no longer matches HEAD, staged tree, or working tree; commit refused');
}
type VerificationJob={readonly kind:'verify';readonly revision:string;readonly filename?:string};
type RebaseJob={readonly kind:'rebase';readonly revision:string;readonly pkg:Package;readonly problem?:string;readonly conflicts?:readonly string[]};
type AfterTransaction=VerificationJob|RebaseJob|undefined;
const handoverMember=(name:string,text:string):Member=>({path:'.laoban/handover/'+name,bytes:new TextEncoder().encode(text)});
const errorDetails=(e:unknown)=>Array.isArray((e as {errors?:unknown}|null)?.errors)?(e as {errors:string[]}).errors.join('\n'):reason(e);
// Legacy receipts predate the stored filename. Recover it only from a
// uniquely matching delivery (including the commit's change/attempt trailers).
async function verificationFilename(s:PatchServices,q:Scope,commit:string,filename?:string){
    if(filename)return filename;
    try{
        const matches=(await discover(s,q,{})).filter(d=>d.pkg&&d.pkg.manifest.project===q.project&&commitMessage(d.pkg).trim()===commit.trim());
        if(matches.length===1)return s.patchAccess.fileName(matches[0]!.path);
    }catch{/* An unavailable inbox cannot prevent an ordinary check. */}
    return 'Unknown (original delivery not available)';
}
const deliveryFooter=(s:PatchServices,filename:string,commit:string)=>s.output('Patch: '+filename+'\nCommit: '+subject(commit)+'\n');
async function checkCommitted(s:PatchServices,c:ExecutionContext,q:Scope,job:VerificationJob,result:DeliveryResult,session:DeliverySession,beforeHandover?:()=>Promise<void>){
    const a=s.patchAccess,{revision}=job;
    const commit=await a.commitInfo(q.root,revision);
    const filename=await verificationFilename(s,q,commit.message,job.filename);
    let sessionId=session.id;
    result.filename=filename;result.revision=revision;result.subject=subject(commit.message);
    result.phase=q.dispatch?'check queued':'check running';await session.update?.();
    await a.recordCheck(q.root,revision,'pending');
    const start=await a.head(q.root);
    s.output('Running laoban check — '+filename+'\n');
    let failure:unknown;
    let failed=false;
    try{
        // Ordinary check, either locally or on an explicitly enabled environment worker.
        // The worker is offered the integrated revision, not a moving HEAD.
        await s.verifyPatch(c,q.root,id=>{sessionId=id;},session,{delivery:{filename,revision,subject:subject(commit.message),
            ...(result.manifest?{thread:result.manifest.thread.id,change:result.manifest.change.id,attempt:result.manifest.change.attempt}:{})},onReport:path=>{result.failureReport=path;},onWorkerDispatch:()=>{result.workerDispatch=true;},
            onWorkerRevision:sha=>{result.workerRevision=sha;},onWorkerAssigned:async worker=>{result.worker=worker;result.phase='check offered';await session.update?.();}},q.dispatch);
    }catch(e){failed=true;failure=e;}
    result.check=!failed;
    const end=await a.head(q.root);
    const moved=result.workerDispatch?result.workerRevision!==revision:start!==revision||end!==revision;
    result.headMoved=moved;
    await a.recordCheck(q.root,revision,moved?'inconclusive':failed?'failed':'passed');
    if(moved)s.output(result.workerDispatch?'Worker did not return definitive revision evidence.\n':'HEAD changed before/during check; result is not proof for a single revision.\n');
    if(!failed){s.output('Delivery integrated; check PASSED.\n');deliveryFooter(s,filename,commit.message);return;}
    result.phase='check failed — handover';await session.update?.();
    s.output('Delivery integrated; check FAILED. Commit '+revision+' retained. Fix forward.\n');
    try{
        await beforeHandover?.();
        const note='Verification failed after integration. Investigate the evidence; this failure is not necessarily caused by the delivery. Fix forward with a new change ID.\n'
            +'Project: '+q.project+'\nPatch: '+filename+'\nIntegrated revision: '+revision+'\nHEAD at check start: '+start+'\nHEAD at check end: '+end
            +(result.failureReport?'\nFailure report: '+result.failureReport:'')
            +'\nArchive contains the current working tree, not a historical checkout.\nCommit message:\n'+commit.message+'\nVerification error:\n'+errorDetails(failure)+'\n';
        const handover:Handover={members:[handoverMember('FOR_AI.md',note)],...(sessionId?{sessionId}:{})};
        const path=await s.rebaseArchive(c,q.root,handover);
        result.archive=path;
        s.output('AI handover ZIP: '+path+'\n'+(result.failureReport?'Upload the failure report first; use the ZIP if source is needed.':'Upload this ZIP to the development conversation.')+'\n');
    }catch(e){s.error('Could not create handover ZIP: '+reason(e)+'\n');}
    deliveryFooter(s,filename,commit.message);
    throw failure;
}
async function afterTransaction(s:PatchServices,c:ExecutionContext,q:Scope,job:AfterTransaction,result:DeliveryResult,session:DeliverySession,full=false,beforeHandover?:()=>Promise<void>){
    if(!job)return;
    if(job.kind==='verify')return checkCommitted(s,c,q,job,result,session,beforeHandover);
    result.phase='rebase handover';await session.update?.();
    const {pkg:p,revision,problem,conflicts}=job;
    // Package the live tree after releasing the transaction lock.
    const handover:Handover={members:[
        handoverMember('FOR_AI.md','Patch does not apply. Rebase against the source in this review archive. Keep project, thread and change IDs and the supersedes and resolves lists; increment attempt.\nPatch: '+s.patchAccess.fileName(p.path)+'\nSession: '+session.id+'\nRevision at applicability failure: '+revision+(conflicts?.length?'\nUnresolved files:\n'+conflicts.join('\n'):'')+'\nApplicability and merge errors:\n'+problem+'\n'),
        handoverMember('change.yaml',JSON.stringify(p.manifest,null,2)+'\n'),handoverMember('commit.txt',p.message),
        {path:'.laoban/handover/change.patch',bytes:p.patch}
    ]};
    const path=await s.rebaseArchive(c,q.root,handover);
    result.archive=path;
    s.output('REBASE REQUIRED — patch does not apply.\nReview archive: '+path+'\n'+
        'Request rebase: '+p.manifest.thread.id+'/'+p.manifest.change.id+'; increment attempt to '+(p.manifest.change.attempt+1)+'.\n');
    if(conflicts?.length)s.output('Unresolved files: '+conflicts.join(', ')+'\n');
    else s.output('Automatic merge unavailable; see review archive for Git diagnostics.\n');
    if(full)s.output('Current Git SHA: '+revision+'\nPrevious base: '+(p.manifest.baseRevision??p.manifest.baseSnapshot)+'\nApplicability errors:\n'+problem+'\n');
    deliveryFooter(s,s.patchAccess.fileName(p.path),p.message);
    throw Error('Patch does not apply; working tree unchanged');
}
async function integrate(s:PatchServices,c:ExecutionContext,q:Scope,r:Receipt,result:DeliveryResult,full=false){
    const a=s.patchAccess;
    result.filename=a.fileName(r.path);result.manifest=r.manifest;result.subject=subject(r.message);
    const thread=(await threadViews(a,q.root)).find(t=>t.id===r.manifest.thread.id);
    if(thread?.state==='closed')throw Error('Thread is closed; reopen it before recovering the delivery');
    let committed=await a.head(q.root);
    if(committed===r.head){
        await assertPending(s,q,r);
        const messages=(await a.history(q.root,r.manifest.change.id,r.manifest.thread.id)).map(entry=>entry.message);
        if(containsChange(messages,r.manifest))throw Error('Delivery already integrated');
        if(containsSupersession(messages,r.manifest))throw Error('Delivery superseded by an integrated delivery');
        committed=await a.commit(q.root,commitMessage(r));
    }else await a.idle(q.root);
    const info=await a.commitInfo(q.root,committed);
    if(info.parents.length!==1||info.parents[0]!==r.head||info.message.trim()!==commitMessage(r).trim())throw Error('HEAD is not the exact pending delivery commit; inspect before advancing thread');
    if(await a.commitTree(q.root,committed)!==r.tree||await a.tree(q.root)!==r.tree||await a.status(q.root))throw Error('Commit completed at '+committed+' but workspace/index changed; inspect before advancing thread');
    result.revision=committed;
    await a.tag(q.root,r.manifest.thread.id,committed);
    const record:ThreadRecord={id:r.manifest.thread.id,title:thread?.title===thread?.id?r.manifest.thread.title:thread?.title??r.manifest.thread.title,state:'active',deliveryFile:a.fileName(r.path),check:{revision:committed,state:'pending'}};
    await saveThread(a,q.root,record);
    await a.clearReceipt(q.root);
    s.output('Committed '+committed+'\n');if(full)s.output('Thread: laoban/thread/'+r.manifest.thread.id+'\n');
    return {kind:'verify',revision:committed,filename:a.fileName(r.path)} as const;
}
async function receive(s:PatchServices,c:ExecutionContext,q:Scope,o:Options,found:readonly Discovered[],result:DeliveryResult,session?:DeliverySession):Promise<AfterTransaction>{
    const a=s.patchAccess;
    await a.idle(q.root);
    const interrupted=parseReceipt(await a.readReceipt(q.root));
    if(interrupted){if(o.file)throw Error('Interrupted delivery pending; run patch receive without --file to recover');s.output('Recovering interrupted delivery\n');return integrate(s,c,q,interrupted,result,o.full);}
    if(await a.status(q.root))throw Error('Working tree or index is not clean; no delivery applied');
    const rows=await scan(s,q,o,found),eligible=rows.filter(r=>r.state==='new'||r.state==='conflict');
    const historical=rows.filter(r=>['already-applied','likely-applied'].includes(r.state));
    if(historical.length)show(s,historical,o);
    if(!eligible.length){const remaining=relevant(rows,o).filter(r=>!['already-applied','likely-applied'].includes(r.state));if(remaining.length||!historical.length)show(s,remaining,o);if(rows.some(r=>!['committed','wrong-project','superseded','already-applied','likely-applied'].includes(r.state))||o.file&&!rows.some(r=>['committed','superseded','already-applied','likely-applied'].includes(r.state)))throw Error('No eligible delivery');return;}
    // Scan order is newest first. Superseded attempts are excluded by scan.
    const row=eligible[0]!,p=row.pkg!;
    if(!o.file&&eligible.some(other=>other!==row&&other.manifest&&same(p.manifest,other.manifest)&&other.manifest.change.attempt===p.manifest.change.attempt&&
        (JSON.stringify(other.manifest.supersedes??[])!==JSON.stringify(p.manifest.supersedes??[])||JSON.stringify(other.manifest.resolves??[])!==JSON.stringify(p.manifest.resolves??[])||other.pkg!.message!==p.message||other.pkg!.patch.length!==p.patch.length||other.pkg!.patch.some((byte,i)=>byte!==p.patch[i]))))throw Error('Different packages claim the same change and attempt; select one with --file');
    result.filename=a.fileName(p.path);result.patchCheck=row.state==='new';result.manifest=p.manifest;result.subject=subject(p.message);result.phase='integrating';await session?.update?.();
    if(session){
        const known=taskPatches(await s.readDeliverySessions(q.root),parseManifest,q.project).find(r=>r.key===logicalKey(p.manifest));
        if(known)result.patchNumber=known.number;
        await session.update?.();
    }
    s.output('Receiving '+a.fileName(p.path)+'\nCommit: '+subject(p.message)+'\n');
    if(o.full){s.output('File: '+p.path+'\nProject: '+p.manifest.project+'\nThread: '+p.manifest.thread.id+' ('+p.manifest.thread.title+')\nChange: '+p.manifest.change.id+' #'+p.manifest.change.attempt+'\nPackage valid\n');s.output(row.threadState==='unknown'?'New development thread; will register on successful commit\n':'Known active thread\n');}
    if(q.head!==await a.head(q.root)||await a.status(q.root))throw Error('Repository changed during delivery inspection');
    if(row.alreadyPresent?.length){s.output('Already present: '+row.alreadyPresent.length+' file(s).\n');if(o.full)s.output(row.alreadyPresent.join('\n')+'\n');}
    if(row.state==='conflict')return {kind:'rebase',revision:q.head,pkg:p,...(row.reason?{problem:row.reason}:{}),...(row.conflicts?{conflicts:row.conflicts}:{})};
    if(o.full&&p.manifest.baseRevision!==q.head)s.output('Delivery baseline differs or is unknown; patch applicability checked against '+q.head+'\n');
    // Use the delta proven against this exact HEAD, not the original conflicting
    // patch. Commit through the same receipt and transaction as direct delivery.
    await a.apply(q.root,row.merged?.patch??p.patch);
    const tree=await a.tree(q.root);
    if(row.merged&&tree!==row.merged.tree)throw Error('Staged tree differs from the verified three-way merge; inspect before committing');
    result.integration=row.merged?'three-way':'direct';
    if(row.merged)s.output('Concurrent changes merged automatically.\n');
    if(tree===await a.commitTree(q.root,q.head))throw Error('Delivery produced no staged change');
    const r:Receipt={version:1,manifest:p.manifest,path:p.path,message:p.message,head:q.head,tree,phase:'applied'};
    await a.writeReceipt(q.root,r);
    if(o.full)s.output('Applied '+p.manifest.thread.id+'/'+p.manifest.change.id+'\n');
    return integrate(s,c,q,r,result,o.full);
}
/** One intake snapshot, oldest arrival first. Every actual applicability check
 * is repeated against HEAD inside its own transaction. Local checks are serial;
 * committed-revision worker checks can overlap both intake and other checks. */
async function receiveBatch(s:PatchServices,c:ExecutionContext,q:Scope,o:Options,found:readonly Discovered[]){
    const a=s.patchAccess;
    const records=await s.readDeliverySessions(q.root);
    const rebases=rebaseEvidence(records,parseManifest);
    const groups=new Map<string,Discovered[]>();
    // Group by logical change, retaining all highest-attempt payloads so the
    // existing ambiguity guard can refuse conflicting duplicate downloads.
    for(const entry of [...found].reverse()){
        const m=entry.pkg?.manifest;
        if(!m){show(s,[{path:entry.path,state:'invalid',reason:entry.reason??'Invalid delivery'}],o);continue;}
        if(m.project!==q.project)continue;
        const key=changeKey(m),group=groups.get(key),attempt=group?.[0]?.pkg?.manifest.change.attempt??0;
        if(m.change.attempt>attempt){groups.delete(key);groups.set(key,[entry]);}
        else if(m.change.attempt===attempt)group!.push(entry);
    }
    const scheduled:Promise<void>[]=[];
    const failures:unknown[]=[];
    let closeIntake!:()=>void;
    const intakeComplete=new Promise<void>(resolve=>{closeIntake=resolve;});
    let integrated=0,rebased=0,attempted=0;
    // Treat a failure before a Git transaction completed as terminal for intake;
    // the recovery receipt/working tree may need human intervention.
    const launch=async(entries:readonly Discovered[])=>{
        const p=entries[0]?.pkg;
        const result:DeliveryResult={phase:'integrating',...(p?{filename:a.fileName(p.path),manifest:p.manifest,subject:subject(p.message)}:{})};
        let signal!: (job:AfterTransaction|undefined)=>void;
        const transactionDone=new Promise<AfterTransaction|undefined>(resolve=>{signal=resolve;});
        let transactionFinished=false;
        const done=s.recordDelivery(q.root,'receive',result,async session=>{
            const job=await a.lock(q.root,async()=>{
                const current={...q,head:await a.head(q.root)};
                return receive(s,c,current,o,entries,result,session);
            });
            transactionFinished=true;signal(job);
            await afterTransaction(s,c,q,job,result,session,o.full,q.dispatch?()=>intakeComplete:undefined);
        }).catch(error=>{failures.push(error);}).finally(()=>{if(!transactionFinished)signal(undefined);});
        scheduled.push(done);
        const job=await transactionDone;
        if(!transactionFinished){await done;return false;}
        if(job?.kind==='verify')integrated++;
        if(job?.kind==='rebase')rebased++;
        // Rebase ZIP acquisition is outside the lock, but finish it before
        // this batch changes HEAD again. Local checks also need stable HEAD.
        if(!q.dispatch||job?.kind!=='verify')await done;
        return true;
    };
    try{
        // Recover a pending receipt independently of whether its download exists.
        if(parseReceipt(await a.readReceipt(q.root))){attempted++;if(!await launch([]))return;}
        for(const entries of groups.values()){
            const m=entries[0]!.pkg!.manifest;
            const messages=(await a.history(q.root,m.change.id,m.thread.id)).map(e=>e.message);
            if(containsChange(messages,m)||containsSupersession(messages,m))continue;
            if(rebases.some(r=>r.archive&&same(r.manifest,m)&&r.manifest.change.attempt===m.change.attempt))continue;
            // An already-closed task or ambiguous duplicate must not prevent
            // independent work. A dirty tree or receipt, however, is unsafe.
            attempted++;
            const ok=await launch(entries);
            if(!ok&&(await a.readReceipt(q.root)||await a.status(q.root)))break;
        }
        if(!attempted)s.output('No actionable delivery packages found\n');
    }finally{
        closeIntake();
        await Promise.all(scheduled);
        if(attempted>1)s.output('Batch: '+integrated+' integrated, '+rebased+' rebase required, '+failures.length+' unsuccessful delivery session(s).\n');
        if(failures.length)throw failures[0];
    }
}
async function pending(s:PatchServices,c:ExecutionContext,q:Scope,action:'verify'|'commit'|'discard',result:DeliveryResult):Promise<AfterTransaction>{
    const a=s.patchAccess,r=parseReceipt(await a.readReceipt(q.root));
    if(action==='verify'){
        if(r)throw Error('Interrupted delivery pending; recover with patch receive before checking');
        const matches=(await threadViews(a,q.root)).filter(t=>t.revision===q.head&&t.check?.revision===q.head);
        if(matches.length!==1)throw Error('HEAD is not a uniquely identified delivery revision; run laoban check');
        return {kind:'verify',revision:q.head,...(matches[0]!.deliveryFile?{filename:matches[0]!.deliveryFile}:{})};
    }
    if(!r)throw Error('No pending delivery');
    if(action==='commit')return integrate(s,c,q,r,result);
    await assertPending(s,q,r);
    await a.discard(q.root);
    await a.clearReceipt(q.root);
    s.output('Discarded only the pending delivery; HEAD unchanged\n');
}
export interface AttentionItem {
    thread?:string|undefined;title?:string|undefined;change?:string|undefined;attempt?:number|undefined;filename:string;state:string;
    revision?:string|undefined;session?:string|undefined;archive?:string|undefined;failureReport?:string|undefined;subject?:string|undefined;reason?:string|undefined;
    number?:number|undefined;key?:string|undefined;resolution?:ResolutionActivity|undefined;responses?:ResolutionLink[]|undefined;
}
async function attention(s:PatchServices,q:Scope){
    const a=s.patchAccess;
    const [records,candidates,threads,receipt]=await Promise.all([
        s.readDeliverySessions(q.root),scan(s,q,{}),threadViews(a,q.root),a.readReceipt(q.root).then(parseReceipt)]);
    const evidence=verificationEvidence(records);
    // Existing thread verification metadata remains useful after session pruning.
    // Prefer actual session evidence whenever it is available for that revision.
    for(const t of threads)if(t.check&&t.check.state!=='pending'&&!evidence.some(e=>e.revision===t.check!.revision)){
        evidence.push({revision:t.check.revision,state:t.check.state,filename:t.deliveryFile,thread:t.id});
    }
    const verification=await unresolvedVerification(evidence,q.head,(x,y)=>a.isAncestor(q.root,x,y));
    const items:AttentionItem[]=[];
    const byManifest=(m:ChangeManifest)=>({thread:m.thread.id,title:threads.find(t=>t.id===m.thread.id)?.title??m.thread.title,change:m.change.id,attempt:m.change.attempt});
    const rebases=rebaseEvidence(records,parseManifest);
    const active:{manifest:ChangeManifest;session:string}[]=[];
    for(const record of records){
        const live=record.liveDelivery;
        if(!live||typeof live.filename!=='string')continue;
        let m:ChangeManifest|undefined;
        try{m=parseManifest(live.manifest);}catch{/* recovery can predate a manifest */}
        if(m&&m.project!==q.project)continue;
        if(m)active.push({manifest:m,session:record.session});
        items.push({...(m?byManifest(m):{}),filename:live.filename,session:record.session,
            revision:sha(live.revision)?live.revision:undefined,state:typeof live.phase==='string'?live.phase:'integrating',
            subject:typeof live.subject==='string'?live.subject:undefined,reason:typeof live.worker==='string'?'Worker: '+live.worker:undefined,
            failureReport:typeof live.failureReport==='string'?live.failureReport:undefined});
    }
    for(const c of candidates){
        if(['committed','superseded','wrong-project','already-applied','applied'].includes(c.state))continue;
        const m=c.manifest;if(m&&active.some(r=>same(r.manifest,m)&&r.manifest.change.attempt===m.change.attempt))continue;
        const e=m&&rebases.find(r=>same(r.manifest,m)&&r.manifest.change.attempt===m.change.attempt);
        items.push({filename:a.fileName(c.path),state:e?.archive?'rebase required':c.state==='new'?'ready':c.state==='conflict'?'rebase required':c.state,
            ...(m?byManifest(m):{}),subject:c.subject,reason:c.reason?.split(/\r?\n/)[0],
            ...(e?.archive?{session:e.session,archive:e.archive}:{})});
    }
    // A rebase request survives Downloads cleanup. Resolve only by reachable
    // Git trailers or an observed newer attempt, never by matching filenames.
    const seen=new Set<string>();
    for(const r of rebases){
        const m=r.manifest,key=changeKey(m);if(m.project!==q.project||seen.has(key))continue;seen.add(key);
        if(active.some(c=>same(c.manifest,m)&&c.manifest.change.attempt>=m.change.attempt)||candidates.some(c=>c.manifest&&same(c.manifest,m)&&c.manifest.change.attempt>=m.change.attempt&&c.state!=='wrong-project'))continue;
        const messages=(await a.history(q.root,m.change.id,m.thread.id)).map(e=>e.message);
        if(containsChange(messages,m)||containsSupersession(messages,m))continue;
        items.push({...byManifest(m),filename:r.filename,state:'rebase required',session:r.session,archive:r.archive,subject:r.subject});
    }
    for(const e of verification.rows){
        if(items.some(i=>i.revision===e.revision))continue;
        const thread=threads.find(t=>t.revision===e.revision);
        // Historical delivery sessions predate stored thread identity; read the
        // exact integrated commit, not a subject match.
        const commit=await a.commitInfo(q.root,e.revision);
        const trailers=commitTrailers(commit.message);
        const trailer=trailers.find(line=>line.startsWith('Development-Thread: '))?.slice('Development-Thread: '.length);
        const change=trailers.find(line=>line.startsWith('Change-Id: '))?.slice('Change-Id: '.length);
        const attempt=Number(trailers.find(line=>line.startsWith('Change-Attempt: '))?.slice('Change-Attempt: '.length));
        items.push({thread:e.thread??thread?.id??trailer,title:thread?.title??threads.find(t=>t.id===(e.thread??trailer))?.title,filename:e.filename??thread?.deliveryFile??'laoban check',
            change,attempt:positive(attempt)?attempt:undefined,revision:e.revision,state:e.state==='failed'?'check failed':e.state==='inconclusive'?'check inconclusive':'check required',
            session:e.session,archive:e.archive,failureReport:e.failureReport,subject:e.subject??subject(commit.message)});
    }
    for(const t of threads)if(t.check?.state==='pending'&&t.revision&&await a.isAncestor(q.root,t.revision,q.head)&&
        !items.some(i=>i.revision===t.revision)&&verification.current!=='passed'){
        items.push({thread:t.id,title:t.title,filename:t.deliveryFile??'laoban check',revision:t.revision,state:'check pending'});
    }
    if(receipt&&!active.some(r=>same(r.manifest,receipt.manifest)))items.unshift({...byManifest(receipt.manifest),filename:a.fileName(receipt.path),state:'interrupted — receive to recover',subject:subject(receipt.message)});
    const headThread=threads.find(t=>t.check?.revision===q.head);
    const current:VerificationState=verification.current==='unverified'?(headThread?.check?.state??'unverified'):verification.current;
    // The view is only a snapshot. Never call a changed HEAD green.
    const dirty=!!await a.status(q.root);
    const stable=await a.head(q.root)===q.head;
    const currentStatus=stable&&!dirty?current:'inconclusive';
    const history=taskPatches(records,parseManifest,q.project),resolutions=resolutionActivities(records);
    for(const i of items){
        const key=i.thread&&i.change?i.thread+'/'+i.change:undefined;
        const row=history.find(r=>r.session===i.session)??history.find(r=>key&&r.key===key)??history.find(r=>i.revision&&r.revision===i.revision);
        if(row){i.number=row.number;i.key=row.key;}
        // A request is specific to a failed attempt/check session. A replacement
        // or a later failed check is new evidence and must demand attention again.
        const matches=resolutions.filter(r=>r.targetSession===i.session&&r.key===i.key&&r.number===i.number);
        i.resolution=matches.find(r=>r.ignored)??matches[0];
    }
    const links=await resolutionLinks(history,resolutions,candidates.flatMap(c=>c.manifest&&c.manifest.project===q.project&&
        !['committed','superseded','wrong-project','already-applied','applied','invalid'].includes(c.state)?
        [{manifest:c.manifest,filename:a.fileName(c.path),state:c.state}]:[]),evidence,revision=>a.isAncestor(q.root,revision,q.head));
    for(const i of items)i.responses=links.filter(l=>l.target.session===i.session&&l.target.key===i.key);
    // Only explicit, verified corrective deliveries close historical failures.
    // A received or failed correction must never conceal an unresolved conflict.
    const outstanding=items.filter(i=>!i.responses?.some(l=>l.state==='verified'));
    return {project:q.project,revision:q.head,check:currentStatus,session:verification.session,dirty,headMoved:!stable,items:outstanding,threads,history,resolutions,links,evidence};
}
async function showAttention(s:PatchServices,q:Scope,o:Options){
    const limit=reportOutcome(compileSessionQuery({last:o.last??'5'}),s.error).count!;
    const {threads,history,resolutions,evidence,...view}=await attention(s,q);
    const recovered=await recentRecoveries(history,evidence,view.links,q.head,(a,b)=>s.patchAccess.isAncestor(q.root,a,b),limit);
    const seenVerified=new Set<string>();
    const recent=history.filter(r=>{if(r.state!=='verified'||seenVerified.has(r.key)||view.items.some(i=>i.revision===r.revision&&i.state==='check failed'))return false;seenVerified.add(r.key);return true;}).slice(0,limit);
    const actions=attentionActions(view.items,view.links);
    const recoveredKeys=new Set(recovered.map(r=>r.patch.key));
    const visibleRecent=recent.filter(r=>!recoveredKeys.has(r.key));
    if(o.json){s.output(JSON.stringify({...view,recent,recovered,actions},null,2)+'\n');return;}
    s.output('HEAD '+view.revision.slice(0,12)+' — '+view.check.toUpperCase()+(view.dirty?' (working tree dirty)':view.headMoved?' (HEAD moved)':'')+'\n');
    if(!o.full){
        const groups=Object.entries(actions).filter(([stage])=>stage!=='ignored') as [Exclude<keyof typeof actions,'ignored'>,typeof actions.incoming][];
        if(!groups.some(([,rows])=>rows.length))s.output('No outstanding deliveries\n');
        for(const [stage,rows] of groups){
            if(!rows.length)continue;
            s.output('\n'+actionHeadings[stage]+'\n');
            s.output(historyTable([['PATCH FILE','#','TASK','STATUS','NEXT ACTION'],...rows.map(i=>[
                i.filename,String(i.number??'—')+(i.resolves.length?' (for '+i.resolves.map(n=>'#'+n).join(', ')+')':''),i.task,i.status,i.nextAction])]));
        }
        if(actions.ignored.length)s.output('\n'+actions.ignored.length+' ignored (see patch status --full)\n');
        if(recovered.length)s.output('\nRecently recovered\n'+historyTable([['#','PATCH FILE','TASK','RESULT'],...recovered.map(r=>[String(r.patch.number),r.patch.filename,r.patch.manifest?.thread.title??'—',recoveryStatus(r)])]));
        if(visibleRecent.length)s.output('\nRecently verified\n'+historyTable([['#','PATCH FILE','TASK'],...visibleRecent.map(r=>[
            String(r.number),r.filename,r.manifest?.thread.title??'—'])]));
        return;
    }
    if(!view.items.length)s.output('No outstanding deliveries\n');
    const groups=[
        ['Ignored',view.items.filter(i=>i.resolution?.ignored)],
        ['Needs your attention',view.items.filter(i=>!i.resolution?.ignored&&(!i.resolution?.copied||!!i.responses?.length)&&i.state!=='ready'&&!['integrating','rebase handover','check queued','check running','check offered','check failed — handover'].includes(i.state))],
        ['Incoming',view.items.filter(i=>i.state==='ready')],
        ['In progress',view.items.filter(i=>['integrating','rebase handover','check queued','check running','check offered','check failed — handover'].includes(i.state))],
        ['Resolution requested (clipboard prepared)',view.items.filter(i=>!i.resolution?.ignored&&i.resolution?.copied&&!i.responses?.length)]
    ] as const;
    for(const [title,rows] of groups){
        if(!rows.length)continue;
        s.output('\n'+title+'\n');
        s.output(historyTable([['PATCH FILE','#','TASK','CHANGE','STATUS','NEXT ACTION'],...rows.map(i=>[
            i.filename,String(i.number??'—'),itemTask(i),i.subject??'—',i.responses?.length?i.state+' — '+resolutionSummary(i.responses):i.state,i.resolution?.ignored?'—':nextAction(i)])]));
        if(o.full)for(const i of rows){
            s.output('  '+i.filename+(i.revision?' @ '+i.revision:'')+(i.session?' ('+i.session+')':'')+'\n');
            if(i.reason)s.output('  Reason: '+i.reason+'\n');
            if(i.failureReport)s.output('  Failure report: '+i.failureReport+'\n');
            if(i.archive)s.output('  AI handover ZIP: '+i.archive+'\n');
        }
    }
    const verifiedTargets=new Set(view.links.filter(l=>l.state==='verified').map(l=>l.target.session));
    const links=o.full?view.links:view.links.filter(l=>l.state==='verified'?recent.some(r=>r.session===l.response.session):!verifiedTargets.has(l.target.session)&&
        (view.items.some(i=>i.session===l.target.session||i.session===l.response.session||i.filename===l.response.filename)||!l.response.session));
    if(links.length)s.output('\nResolution deliveries\n'+resolutionTable(links));
    if(recovered.length)s.output('\nRecently recovered\n'+historyTable([['#','PATCH FILE','RESULT','FAILED SESSION','VERIFIED SESSION','REVISION'],...recovered.map(r=>[String(r.patch.number),r.patch.filename,recoveryStatus(r),r.failureSession,r.proof.session??'—',r.proof.revision]) ]));
    if(visibleRecent.length)s.output('\nRecently verified\n'+historyTable([['#','TASK','CHANGE','COMMIT'],...visibleRecent.map(r=>[
        String(r.number),r.manifest?.thread.title??'—',r.subject??r.filename,r.revision?.slice(0,12)??'—'])]));
}
const resolutionTable=(links:readonly ResolutionLink[])=>historyTable([['RESOLVES','RESPONSE','STATUS','TASK'],...links.map(l=>[
    '#'+l.target.number+' '+l.target.key,(l.response.number?'#'+l.response.number+' ':'')+l.response.filename,l.state,l.response.manifest.thread.title
])]);
async function showThreads(s:PatchServices,q:Scope,o:Options){
    const view=await attention(s,q);
    const existing=new Map(view.threads.map(t=>[t.id,{...t,state:t.state as string}]));
    for(const i of view.items)if(i.thread&&!existing.has(i.thread))existing.set(i.thread,{id:i.thread,title:i.title??i.thread,state:'incoming'});
    const rows=[...existing.values()].map(t=>{
        const items=view.items.filter(i=>i.thread===t.id&&!i.resolution?.ignored);
        return {...t,attention:items,summary:items.length?items.map(i=>i.state).filter((x,i,a)=>a.indexOf(x)===i).join(', '):
            t.state==='closed'?'closed':t.revision?'no outstanding deliveries':'no deliveries yet'};
    }).filter(t=>o.all||t.state!=='closed'||t.attention.length).sort((a,b)=>Number(!!b.attention.length)-Number(!!a.attention.length)||a.id.localeCompare(b.id));
    if(o.json){s.output(JSON.stringify(rows,null,2)+'\n');return;}
    if(!rows.length){s.output('No development threads\n');return;}
    s.output(historyTable([['THREAD','TITLE','STATE','LAST DELIVERY','REVISION','ATTENTION'],...rows.map(t=>[
        t.id,t.title,t.state,t.deliveryFile??'—',t.revision?.slice(0,12)??'—',t.summary])]));
    for(const t of rows)for(const i of t.attention){
        s.output('  '+t.id+': '+i.filename+(i.session?' ('+i.session+')':'')+(i.archive?' → '+i.archive:'')+'\n');
    }
}
async function showTaskStatus(s:PatchServices,q:Scope,pattern:string|undefined,o:Options){
    const view=await attention(s,q);
    const tasks=new Map(view.threads.map(t=>[t.id,t.title]));
    for(const row of view.history)if(row.manifest&&!tasks.has(row.manifest.thread.id))tasks.set(row.manifest.thread.id,row.manifest.thread.title);
    for(const row of view.items)if(row.thread&&!tasks.has(row.thread))tasks.set(row.thread,row.title??row.thread);
    const latest=view.history.find(r=>r.manifest&&r.session.endsWith('-patch-receive'));
    let selected:string[];
    if(pattern!==undefined){
        let regex:RegExp;try{regex=new RegExp(pattern,'i');}catch{throw Error('Invalid task regular expression: '+pattern);}
        selected=[...tasks].filter(([id,title])=>regex.test(id)||regex.test(title)).map(([id])=>id);
    }else selected=latest?.manifest?[latest.manifest.thread.id]:[];
    if(!selected.length){s.output(pattern===undefined?'No attempted development task yet; supply a task name or regular expression.\n':'No matching development tasks.\n');return;}
    const rows=selected.map(id=>{
        const keys=new Set(view.history.filter(r=>r.manifest?.thread.id===id).map(r=>r.key));
        const history=view.history.filter(r=>keys.has(r.key));
        return {id,title:tasks.get(id)??id,history,attention:view.items.filter(i=>i.thread===id),resolutions:view.resolutions.filter(r=>r.task===id),links:view.links.filter(l=>l.target.key.startsWith(id+'/')||l.response.manifest.thread.id===id||view.resolutions.some(r=>r.task===id&&r.targetSession===l.target.session))};
    });
    if(o.json){s.output(JSON.stringify({selectedFrom:pattern===undefined?latest?.session:undefined,tasks:rows},null,2)+'\n');return;}
    if(pattern===undefined)s.output('Selected task from last patch reception: '+latest?.session+'\n');
    for(const t of rows){
        s.output('\nTask: '+t.title+' ('+t.id+')\n');
        if(t.attention.length)s.output(historyTable([['#','CHANGE','STATUS','NEXT ACTION'],...t.attention.map(i=>[
            String(i.number??'—'),i.subject??i.filename,i.resolution?.ignored?'ignored — '+i.state:i.responses?.length?i.state+' — '+resolutionSummary(i.responses):i.resolution?.copied?'resolution requested — '+i.state:i.state,i.resolution?.ignored?'—':nextAction(i)])]));
        if(t.history.length)s.output('\nDelivery history\n'+historyTable([['#','ATTEMPT','CHANGE','RESULT','COMMIT','SESSION'],...t.history.map(r=>[
            String(r.number),String(r.manifest?.change.attempt??'—'),r.subject??r.filename,r.state,r.revision?.slice(0,12)??'—',r.session])]));
        else s.output('No recorded deliveries.\n');
        if(t.resolutions.length)s.output('\nResolution history\n'+historyTable([['#','PATCH','RESULT','SESSION'],...t.resolutions.map(r=>[
            String(r.number),r.filename,r.ignored?'ignored':r.copied?'clipboard prepared':'requested — clipboard not confirmed',r.session])]));
        if(t.links.length)s.output('\nResolution deliveries\n'+resolutionTable(t.links));
    }
}
async function readEvidence(s:PatchServices,path:string|undefined):Promise<Uint8Array|undefined>{
    if(!path)return undefined;
    try{return await s.configFiles.inspect(path)==='file'?await s.configFiles.readBytes(path):undefined;}catch{return undefined;}
}
function selectFailure(view:Awaited<ReturnType<typeof attention>>,selector:string|undefined){
    const index=new Map(view.history.map((r,i)=>[r.session,i] as const));
    const outstanding=view.items.filter(i=>canResolve(i)&&!i.resolution?.ignored).sort((x,y)=>(index.get(x.session!)??Number.MAX_SAFE_INTEGER)-(index.get(y.session!)??Number.MAX_SAFE_INTEGER));
    let selected:AttentionItem|undefined;
    if(selector===undefined)selected=outstanding[0];
    else if(/^-[1-9]\d*$/.test(selector))selected=outstanding[Number(selector.slice(1))];
    else if(/^[1-9]\d*$/.test(selector)){
        const matches=outstanding.filter(i=>i.number===Number(selector));
        if(matches.length>1)throw Error('Several outstanding sessions share patch #'+selector+'; use a newer attempt or explicit session ID');
        selected=matches[0];
    }else selected=outstanding.find(i=>i.session===selector);
    if(!selected)throw Error('No matching outstanding failed delivery'+(selector?' for '+selector:'')+'; use patch status to see actions');
    return selected;
}
async function ignoreTasks(s:PatchServices,q:Scope,selector:string){
    const view=await attention(s,q);
    const values=selector.split(',').map(v=>v.trim());
    if(values.length>1&&values.some(v=>!/^[1-9]\d*$/.test(v)))throw Error('Supply comma-separated positive patch numbers');
    const selected=values.map(v=>selectFailure(view,v));
    const sessions=new Set<string>();
    for(const i of selected){
        if(sessions.has(i.session!))throw Error('Duplicate patch #'+i.number);
        sessions.add(i.session!);
    }
    for(const i of selected){
        const result:ResolutionResult={targetSession:i.session!,key:i.key!,number:i.number!,task:i.thread,title:i.title,filename:i.filename,attempt:i.attempt,revision:i.revision,copied:false,ignored:true};
        await s.recordResolution(q.root,result,async()=>{});
        s.output('Ignored #'+i.number+' — '+i.filename+' (failure retained in history; verification unchanged).\n');
    }
}
async function resolveTask(s:PatchServices,c:ExecutionContext,q:Scope,selector:string|undefined){
    const view=await attention(s,q),a=s.patchAccess;
    const selected=selectFailure(view,selector);
    const i=selected,number=i.number!,targetSession=i.session!,key=i.key!;
    const row=view.history.find(r=>r.session===targetSession)??view.history.find(r=>r.key===key);
    const result:ResolutionResult={targetSession,key,number,task:i.thread,title:i.title,filename:i.filename,attempt:i.attempt,revision:i.revision,copied:false};
    s.output('Selected '+(selector===undefined?'most recent outstanding failure ':selector.startsWith('-')?'previous outstanding failure ':'')+'#'+number+' — '+itemTask(i)+'\n'+
        i.filename+' — '+i.state+' ('+targetSession+')\n');
    await s.recordResolution(q.root,result,async resolutionSession=>{
        s.output('Session: '+resolutionSession+'\n');
        const head=await a.head(q.root);
        const manifest=row?.manifest;
        const rebase=i.state==='rebase required';
        const report=await readEvidence(s,i.failureReport);
        if(report)result.failureReport=i.failureReport;
        const ref:ResolutionReference={number,session:targetSession,key};
        const refs=[...(manifest?.resolves??[]).filter(r=>r.session!==targetSession),ref];
        const resolutionYaml='resolves:\n'+refs.map(r=>'  - number: '+r.number+'\n    session: '+r.session+'\n    key: '+r.key+'\n').join('');
        const prompt='Laoban task: '+itemTask(i)+'\nProject: '+q.project+'\nPatch #'+number+': '+i.filename+'\n'+
            'Development thread: '+(i.thread??'unknown')+'\nChange: '+(i.change??manifest?.change.id??'unknown')+'\n'+
            'Original session: '+targetSession+'\nCurrent Git SHA: '+head+'\n'+
            (i.revision?'Integrated revision: '+i.revision+'\n':'')+(i.subject?'Commit: '+i.subject+'\n':'')+
            (rebase?'Rebase the original delivery against the attached current source. Keep the project, thread and change IDs and supersedes list; increment attempt to '+((i.attempt??manifest?.change.attempt??1)+1)+'.\n':
                i.state==='check inconclusive'?'Verification is inconclusive, not proof of a software defect. Investigate the evidence and establish a definitive check before proposing a code fix. The original commit is retained.\n':
                'Investigate the reported verification failure. This does not establish that this patch caused the failure. The original commit is retained; fix forward with a new change ID in the same development thread.\n')+
            'Return a Laoban delivery ZIP following the project AI_DELIVERY.md instructions.\n'+
            'Include the following in change.yaml to link this response to the exact failed delivery. Preserve inherited references on rebase; for a fix forward retain earlier references only if still addressed. Do not change reference values.\n'+resolutionYaml;
        let extra='';
        let optionalArchive:string|undefined;
        if(!rebase&&report){
            for(const path of [i.resolution?.archive,i.archive])if(path){
                try{if(await s.configFiles.inspect(path)==='file'){optionalArchive=path;break;}}catch{/* Recreate if the earlier file has gone. */}
            }
        }
        if(rebase||!report||!optionalArchive){
            // Preserve original delivery material, including when the download
            // has been removed. Never construct a missing patch from a subject.
            let members:Member[]=[],reusable:string|undefined;
            if(rebase){
                for(const path of [i.resolution?.archive,i.archive]){
                    if(!path)continue;
                    try{
                        const old=s.decodeDelivery(await a.read(path));
                        const snapshot=old.find(m=>m.path==='.laoban/review.json');
                        const meta:unknown=snapshot?JSON.parse(decode(snapshot.bytes)):undefined;
                        const source=old.filter(m=>['.laoban/handover/change.yaml','.laoban/handover/change.patch','.laoban/handover/commit.txt'].includes(m.path));
                        if(source.length!==3)continue;
                        const originalManifest=parseManifest(JSON.parse(decode(source.find(m=>m.path.endsWith('/change.yaml'))!.bytes)));
                        if(!manifest||!same(originalManifest,manifest)||originalManifest.change.attempt!==manifest.change.attempt)continue;
                        members=source;
                        if(isDocumentObject(meta)&&meta.commitSha===head&&meta.dirty===false&&!await a.status(q.root)&&old.some(m=>m.path==='.laoban/handover/FOR_AI.md'&&decode(m.bytes).includes(resolutionYaml))){reusable=path;break;}
                    }catch{/* Unavailable, stale or oversized earlier archive: rebuild using the download if possible. */}
                }
                const found=members.length?[]:await discover(s,q,{});
                const original=found.find(e=>e.pkg&&manifest&&same(e.pkg.manifest,manifest)&&e.pkg.manifest.change.attempt===manifest.change.attempt)?.pkg;
                if(original)members=[handoverMember('change.yaml',JSON.stringify(original.manifest,null,2)+'\n'),handoverMember('commit.txt',original.message),{path:'.laoban/handover/change.patch',bytes:original.patch}];
                if(!members.length)extra='Original patch unavailable in this workspace; use the original delivery from the AI conversation.\n';
            }
            const taskMember=i.thread?[handoverMember('task.json',JSON.stringify({version:1,project:q.project,thread:{id:i.thread,title:itemTask(i)}},null,2)+'\n')]:[];
            const current=reusable??await s.rebaseArchive(c,q.root,{sessionId:targetSession,members:[handoverMember('FOR_AI.md',prompt+extra),...taskMember,...members]});
            result.archive=current;
            s.output((rebase||!report?'Upload current source ZIP: ':'Current source ZIP (if needed): ')+current+'\n');
        }else{
            // Report is the compact handover. An earlier source snapshot is
            // optional, not represented as the current revision.
            result.archive=optionalArchive;s.output('Earlier source ZIP (if needed): '+optionalArchive+'\n');
        }
        if(report)s.output('Failure report: '+i.failureReport+'\n');
        const details=report?new TextDecoder().decode(report):'';
        const limit=24000;
        const clipboard=prompt+extra+(result.archive?'Review ZIP: '+result.archive+'\n':'')+
            (details?'\nFailure report:\n'+details.slice(0,limit)+(details.length>limit?'\n[Trimmed; upload full report: '+i.failureReport+']\n':''):'');
        if(await a.head(q.root)!==head)throw Error('HEAD changed while preparing the handover; run task resolve again for current source.');
        if(!s.copyToClipboard)throw Error('Clipboard unavailable; prepared files and instructions are listed above.\n'+clipboard);
        try{await s.copyToClipboard(clipboard);}
        catch(error){throw Error('Clipboard failed: '+reason(error)+'\nCopy these instructions manually:\n'+clipboard);}
        result.copied=true;
        s.output('AI instructions copied to clipboard. Paste into the '+itemTask(i)+' conversation'+(rebase||!report?' after uploading the source ZIP':'')+'.\n');
    });
}
export function registerPatchCommands<C>(cli:CliTypeclass<C>,root:C,s:PatchServices){
    const task=cli.command(root,'task');cli.description(task,'Start, inspect and resolve AI-assisted development tasks');
    registerCommand(cli,task,{name:'start',description:'Create a development thread and an AI starter review ZIP',
        arguments:[{syntax:'<title>',description:'Human-readable task title'}],
        options:[{flags:'--id <id>',description:'Explicit development thread ID (default: derived from title)'},{flags:'--directory <path>',description:'Directory within the target Git project'}],
        action:async([title]:[string],o:Options&{id?:string})=>runWithObservability(cli.options<GlobalOptions>(root),s.output,async context=>{
            const thread=o.id??taskId(title);
            if(!nonblank(title)||!id(thread))throw Error('Invalid task title or ID; use --id with a valid development thread ID');
            const q=await scope(s,o),a=s.patchAccess;
            if((await threadViews(a,q.root)).some(t=>t.id===thread))throw Error('Thread already exists: '+thread+'; choose a distinct --id');
            const init=await loadTaskInit(s.configFiles,q.root,s.formats);
            const {prompt,handover}=await taskHandover(s.configFiles,q.root,init,{project:q.project,id:thread,title});
            // A failed context acquisition or ZIP must not create a thread.
            // Archive outside the transaction lock; only registry mutation is serialised.
            const archive=await s.rebaseArchive(context,q.root,handover);
            await a.lock(q.root,()=>changeThread(s,q,thread,'start',title));
            s.output('Task: '+title+' ('+thread+')\nStarter ZIP: '+archive+'\n\n'+prompt);
        })});
    registerCommand(cli,task,{name:'status',description:'Show activity for the last received task or matching tasks',
        arguments:[{syntax:'[pattern]',description:'Case-insensitive task title or ID regular expression'}],
        options:[{flags:'--directory <path>',description:'Directory within the target Git project'},{flags:'--json',description:'Structured task history'}],
        action:async([pattern]:[string|undefined],o:Options)=>runWithObservability(cli.options<GlobalOptions>(root),s.output,async()=>showTaskStatus(s,await scope(s,o),pattern,o))});
    registerCommand(cli,task,{name:'resolve',description:'Prepare AI handover and copy instructions; defaults to the latest failure',
        arguments:[{syntax:'[number]',description:'Patch number, session ID, or relative selector -1, -2'}],
        options:[{flags:'--directory <path>',description:'Directory within the target Git project'}],
        action:async([selector]:[string|undefined],o:Options)=>runWithObservability(cli.options<GlobalOptions>(root),s.output,async c=>{
            if(cli.options<GlobalOptions&{clip?:boolean}>(root).clip)throw Error('task resolve already prepares its own clipboard content; omit --clip');
            await resolveTask(s,c,await scope(s,o),selector);
        })});
    registerCommand(cli,task,{name:'ignore',description:'Accept outstanding failures without resolving them',
        arguments:[{syntax:'<numbers...>',description:'Patch number, comma-separated patch numbers, or exact failure session ID'}],
        options:[{flags:'--directory <path>',description:'Directory within the target Git project'}],
        action:async([selectors]:[string[]],o:Options)=>runWithObservability(cli.options<GlobalOptions>(root),s.output,async()=>{
            if(!selectors?.length)throw Error('Supply a patch number or failure session ID');
            await ignoreTasks(s,await scope(s,o),selectors.join(','));
        })});
    const parent=cli.command(root,'patch');cli.description(parent,'Receive AI deliveries, see outstanding work and manage development threads');
    cli.helpAfter(parent,'\nEveryday: patch receive, patch status, patch threads.\nAdvanced recovery and compatibility commands are documented in the patch README.\nUse patch status --all for delivery history.');
    const threadCommand=registerCommand(cli,parent,{name:'thread',description:'Inspect changes to integration history since the thread last delivered',
        arguments:[{syntax:'<id>',description:'Development thread ID'}],options:[{flags:'--directory <path>',description:'Directory within the target Git project'}],
        action:async([thread]:[string],o:Options)=>runWithObservability(cli.options<GlobalOptions>(root),s.output,async()=>{
            if(!id(thread))throw Error('Invalid development thread ID');
            const q=await scope(s,o),view=await attention(s,q);
            const t=view.threads.find(t=>t.id===thread),outstanding=view.items.filter(i=>i.thread===thread&&!i.resolution?.ignored);
            if(!t&&!outstanding.length)throw Error('Unknown development thread: '+thread);
            s.output('Thread: '+thread+' — '+(t?.title??outstanding[0]?.title??thread)+'\nState: '+(t?.state??'incoming')+'\n');
            for(const i of outstanding)s.output('  '+i.filename+' — '+i.state+(i.session?' ('+i.session+')':'')+(i.archive?' → '+i.archive:'')+'\n');
            if(!t?.revision){s.output('No integrated deliveries yet\n');return;}
            const d=await s.patchAccess.threadDelta(q.root,thread);
            s.output('Last delivery: '+d.revision+'\nHEAD: '+d.head+'\n'+(d.commits||'No intervening commits\n')+d.files);
        })});
    for(const action of ['start','close','reopen'] as const){
        registerCommand(cli,threadCommand,{name:action,description:action+' a development thread',arguments:[{syntax:'<id>',description:'Development thread ID'}],
            options:[{flags:'--directory <path>',description:'Directory within the target Git project'},...(action==='start'?[{flags:'--title <title>',description:'Human-readable thread title'}]:[])],
            action:async([thread]:[string],o:Options&{title?:string})=>runWithObservability(cli.options<GlobalOptions>(root),s.output,async()=>{
                const q=await scope(s,o);await s.patchAccess.lock(q.root,()=>changeThread(s,q,thread,action,o.title));
            })});
    }
    for(const name of ['status','inbox','receive','verify','commit','discard','threads'] as const){
        registerCommand(cli,parent,{name,hidden:['inbox','verify','commit','discard'].includes(name),description:{status:'Show outstanding deliveries and project verification',inbox:'Inspect incoming and pending deliveries',receive:'Integrate incoming deliveries in arrival order and verify their commits',verify:'Recheck the last delivered revision at HEAD',commit:'Recover an interrupted delivery',discard:'Discard the unmodified pending delivery',threads:'List development threads and outstanding work'}[name],
            options:[{flags:'--directory <path>',description:'Directory within the target Git project'},
                ...(['inbox','receive'].includes(name)?[{flags:'--file <path>',description:'Explicit delivery ZIP'}]:[]),...(['inbox','receive','status'].includes(name)?[{flags:'--full',description:'Show manifest, revision and applicability details'}]:[]),
                ...(['status','inbox','threads'].includes(name)?[{flags:'--json',description:'Emit structured states'}]:[]),...(name==='inbox'?[{flags:'--all',description:'Include integrated, superseded and other-project deliveries in the scan window'}]:[]),...(name==='threads'?[{flags:'--all',description:'Include closed threads without outstanding work'}]:[]),...(name==='status'?[{flags:'--all',description:'Show all recorded delivery sessions'},{flags:'--last <count>',description:'Recent outcomes per section (default: 5); with --all/--failed, limit raw sessions'},{flags:'--failed',description:'Show only failed delivery sessions'}]:[])],
            action:async(_args:[],o:Options)=>runWithObservability(cli.options<GlobalOptions>(root),s.output,async c=>{
                const q=await scope(s,o);
                if(name==='status'){if(o.all||o.failed)s.output(await s.deliveryHistory(q.root,o,q.project));else await showAttention(s,q,o);}
                else if(name==='inbox'){
                    const rows=relevant(await scan(s,q,o),o),r=parseReceipt(await s.patchAccess.readReceipt(q.root));
                    const checks=(await threadViews(s.patchAccess,q.root)).filter(t=>t.check?.revision===q.head).map(t=>({thread:t.id,...t.check!}));
                    if(o.json)s.output(JSON.stringify({project:q.project,revision:q.head,pending:r?{manifest:r.manifest,path:r.path,phase:r.phase}:null,checks,deliveries:rows.map(({pkg,merged,...row})=>({...row,...(merged?{integration:'three-way'}:{})}))},null,2)+'\n');
                    else {show(s,rows,o);if(r)s.output('Pending: '+r.manifest.thread.id+'/'+r.manifest.change.id+' ('+r.phase+')\n');for(const check of checks)s.output('HEAD check: '+check.state.toUpperCase()+' ('+check.thread+')\n');}
                }else if(name==='threads'){await showThreads(s,q,o);}
                else {
                    // File enumeration and ZIP decoding are not Git transactions.
                    const found=name==='receive'?await discover(s,q,o):[];
                    if(name==='receive'&&!o.file){await receiveBatch(s,c,q,o,found);return;}
                    const p=found[0]?.pkg;
                    const result:DeliveryResult=p?{phase:'integrating',filename:s.patchAccess.fileName(p.path),manifest:p.manifest,subject:subject(p.message)}:{};
                    const transaction=(session?:DeliverySession)=>s.patchAccess.lock(q.root,async()=>{
                        const current={...q,head:await s.patchAccess.head(q.root)};
                        return name==='receive'?receive(s,c,current,o,found,result,session):pending(s,c,current,name,result);
                    });
                    if(name==='discard'){await transaction();return;}
                    await s.recordDelivery(q.root,name,result,async session=>{
                        const job=await transaction(session);
                        await afterTransaction(s,c,q,job,result,session,o.full);
                    });
                }
            })});
    }
}

export {patchSessions} from './patch-sessions';
