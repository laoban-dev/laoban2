import {errors,value,makeErrorFromException,isErrors} from '@laoban/errors';
import type {ErrorsOr} from '@laoban/errors';
import type {InspectFileRevision,InspectPath,PathOperations,ReadBinaryFile,ReadDirectoryEntries} from '@laoban/filesystem';
import {validObservationSession} from './observation';
import {compareTime,validSessionTimestamp as utc} from './history';
import {decodeSessionHistorySnapshot,snapshotRecordAction,snapshotUnchanged} from './session-snapshot';
import type {SessionHistorySnapshotStore,SessionHistoryReadOptions} from './session-snapshot';

export interface SessionHistoryAccess {
    readonly paths:Pick<PathOperations,'join'>;
    readonly inspect:InspectPath;
    readonly readBytes:ReadBinaryFile;
    readonly list:ReadDirectoryEntries;
    readonly fileRevision?:InspectFileRevision;
}
type Reader=Pick<SessionHistoryAccess,'paths'|'inspect'|'readBytes'>;
export interface SessionHistoryRecord {
    readonly session:string;
    readonly started:string|null;
    readonly completed:string|null;
    readonly succeeded:boolean|null;
    readonly commandsSucceeded:boolean|null;
    readonly evidenceSucceeded:boolean|null;
    readonly invocation:unknown;
    readonly completionMetadata?:unknown;
    /** Derived on history acquisition; not recorded completion evidence. */
    readonly timedOut?:true;
}
const object=(x:unknown):x is Record<string,unknown>=>typeof x==='object'&&x!==null&&!Array.isArray(x);
const boolean=(x:unknown):boolean|null=>typeof x==='boolean'?x:null;
const cmp=(a:string,b:string)=>a<b?-1:a>b?1:0;
export function decodeSessionHistory(session:string,metadata:unknown,result:unknown):ErrorsOr<SessionHistoryRecord>{
    if(!validObservationSession(session))return errors('Invalid session identifier');
    const warnings:string[]=[];
    const document=(x:unknown,name:string)=> {
        if(x===undefined)return undefined;
        if(!object(x)||x.schema!==1||x.session!==session){
            warnings.push(session+': invalid '+name);return undefined;
        }
        return x;
    };
    const m=document(metadata,'session.json'),r=document(result,'result.json');
    const started=utc(m?.started)?m.started:null,completed=utc(r?.completed)?r.completed:null;
    if(m&&(!started||!object(m.invocation)))warnings.push(session+': invalid session metadata');
    if(r&&(!completed||typeof r.succeeded!=='boolean'))warnings.push(session+': invalid session result');
    return {...value({session,started,completed,succeeded:r&&completed?boolean(r.succeeded):null,
        commandsSucceeded:r&&completed?boolean(r.commandsSucceeded):null,
        evidenceSucceeded:r&&completed?boolean(r.evidenceSucceeded):null,
        invocation:m&&object(m.invocation)?m.invocation:null,...(r?.completionMetadata===undefined?{}:{completionMetadata:r.completionMetadata})}),...(warnings.length?{warnings}:{})};
}
async function sessionsDirectory(access:Reader,root:string):Promise<string|undefined>{
    let directory=root;
    for(const part of ['.laoban','sessions']){
        directory=access.paths.join(directory,part);const kind=await access.inspect(directory);
        if(kind===undefined)return undefined;
        if(kind!=='directory')throw Error('Not an ordinary session directory: '+part);
    }
    return directory;
}
type DocumentName='session.json'|'invocation.json'|'result.json'|'plan.json';
type ReadDocument=(directory:string,session:string,name:DocumentName)=>Promise<ErrorsOr<unknown>>;
async function readDocument(access:Reader,directory:string,session:string,name:DocumentName):Promise<ErrorsOr<unknown>>{
    try{
        const file=access.paths.join(directory,name),kind=await access.inspect(file);
        if(kind===undefined)return value(undefined);
        if(kind!=='file')return errors(session+': not an ordinary '+name);
        return value(JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(await access.readBytes(file))));
    }catch{return errors(session+': cannot read '+name);}
}
/** Reuse only versioned, successfully decoded documents. Discovery, parent
 * inspection and mutable activity stay fresh. Bound retained raw document
 * bytes (not an exact heap-size estimate), since results can contain observations. */
function memoisedDocuments(access:SessionHistoryAccess):ReadDocument{
    const fresh:ReadDocument=(directory,session,name)=>readDocument(access,directory,session,name);
    const fileRevision=access.fileRevision;
    if(!fileRevision)return fresh;
    const maxBytes=64*1024*1024,maxEntries=8192;
    interface CachedDocument {readonly revision:string;readonly bytes:number;readonly data:ErrorsOr<unknown>}
    const cached=new Map<string,CachedDocument>();
    const pending=new Map<string,Promise<ErrorsOr<unknown>>>();
    let retainedBytes=0;
    const forget=(path:string)=>{
        const previous=cached.get(path);
        if(previous){retainedBytes-=previous.bytes;cached.delete(path);}
    };
    const revision=async(path:string)=>{
        try{return await fileRevision(path);}catch{return undefined;}
    };
    const remember=(path:string,entry:CachedDocument)=>{
        forget(path);
        if(entry.bytes>maxBytes)return;
        while(retainedBytes+entry.bytes>maxBytes||cached.size>=maxEntries){
            const oldest=cached.keys().next();
            if(oldest.done)break;
            forget(oldest.value);
        }
        cached.set(path,entry);retainedBytes+=entry.bytes;
    };
    return async(directory,session,name)=>{
        const path=access.paths.join(directory,name),stamp=await revision(path);
        if(stamp===undefined){forget(path);return fresh(directory,session,name);}
        const previous=cached.get(path);
        if(previous?.revision===stamp){
            // Access order rather than insertion order controls eviction.
            cached.delete(path);cached.set(path,previous);
            return previous.data;
        }
        forget(path);
        const key=JSON.stringify([path,stamp]),existing=pending.get(key);
        if(existing)return existing;
        const load=async():Promise<ErrorsOr<unknown>>=>{
            try{
                const bytes=await access.readBytes(path);
                const data=value<unknown>(JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes)));
                // An exclusive document write can still be in progress. Never
                // remember a read under a revision that changed during acquisition.
                if(await revision(path)===stamp)remember(path,{revision:stamp,bytes:bytes.byteLength,data});
                return data;
            }catch{return errors(session+': cannot read '+name);}
        };
        const work=load();pending.set(key,work);
        try{return await work;}finally{pending.delete(key);}
    };
}

/** Read invocation only: useful when a running session has no final result. */
export async function readSessionInvocation(access:Reader,root:string,id:string):Promise<unknown>{
    return readInvocation(access,root,id,(directory,session,name)=>readDocument(access,directory,session,name));
}
async function readInvocation(access:Reader,root:string,id:string,read:ReadDocument):Promise<unknown>{
    if(!validObservationSession(id))return undefined;
    try{
        const directory=await sessionsDirectory(access,root);
        if(!directory)return undefined;
        const child=access.paths.join(directory,id);
        if(await access.inspect(child)!=='directory')return undefined;
        const doc=await read(child,id,'session.json');
        if(isErrors(doc)||!object(doc.value)||doc.value.schema!==1||doc.value.session!==id)return undefined;
        return doc.value.invocation;
    }catch{return undefined;}
}
/** Read exactly one session or nested invocation. Its result belongs to the
 * same recorded identity; do not substitute the outer session's Git snapshot. */
export async function readSessionRecord(access:Reader,root:string,id:string,invocationId?:string):Promise<ErrorsOr<SessionHistoryRecord>>{
    if(!validObservationSession(id)||invocationId!==undefined&&!/^\d+-[A-Za-z0-9_-]+$/.test(invocationId))
        return errors('Invalid session or invocation identifier');
    try{
        const directory=await sessionsDirectory(access,root);
        if(!directory)return errors(id+': session directory unavailable');
        let child=access.paths.join(directory,id);
        if(await access.inspect(child)!=='directory')return errors(id+': session directory unavailable');
        if(invocationId!==undefined){
            child=access.paths.join(child,'invocations');
            if(await access.inspect(child)!=='directory')return errors(id+': invocations unavailable');
            child=access.paths.join(child,invocationId);
            if(await access.inspect(child)!=='directory')return errors(id+': invocation unavailable');
        }
        const [metadata,result]=await Promise.all([readDocument(access,child,id,invocationId===undefined?'session.json':'invocation.json'),readDocument(access,child,id,'result.json')]);
        if(invocationId!==undefined&&[metadata,result].some(d=>!isErrors(d)&&d.value!==undefined&&(!object(d.value)||d.value.invocationId!==invocationId)))
            return errors(id+': invocation identity does not match');
        const decoded=decodeSessionHistory(id,isErrors(metadata)?undefined:metadata.value,isErrors(result)?undefined:result.value);
        const warnings=[...(isErrors(metadata)?metadata.errors:[]),...(isErrors(result)?result.errors:[]),...(decoded.warnings??[])];
        return {...decoded,warnings};
    }catch(e){return makeErrorFromException('Read session '+id,e);}
}
/** Each directory is a session, even when either recording flag was off.
 * Corruption of one document is evidence unavailable, not a failed execution. */
export async function readSessionHistory(access:SessionHistoryAccess,root:string):Promise<ErrorsOr<readonly SessionHistoryRecord[]>>{
    return readHistory(access,root,(directory,session,name)=>readDocument(access,directory,session,name));
}
async function canReuseExpired(access:Reader,child:string,previous:SessionHistoryRecord):Promise<boolean>{
    try{
        return await access.inspect(access.paths.join(child,'result.json'))===undefined&&
            (previous.started!==null||await access.inspect(access.paths.join(child,'session.json'))===undefined);
    }catch{return false;} // Fresh document acquisition retains its normal diagnostics.
}
async function readHistory(access:SessionHistoryAccess,root:string,read:ReadDocument,store?:SessionHistorySnapshotStore,options?:SessionHistoryReadOptions,projectRecord:(row:SessionHistoryRecord)=>SessionHistoryRecord=row=>row):Promise<ErrorsOr<readonly SessionHistoryRecord[]>>{
    try{
        const directory=await sessionsDirectory(access,root);
        if(!directory)return value([]);
        const timeout=options?.timeout;
        const opened=!options?.bypassSnapshot&&timeout?await store?.open(root).catch(()=>undefined):undefined;
        const prior=decodeSessionHistorySnapshot(opened?.snapshot);
        const known=new Map(prior?.records.map(row=>[row.session,row]));
        const entries=(await access.list(directory)).filter(e=>e.kind==='directory'&&validObservationSession(e.name));
        const rows:SessionHistoryRecord[]=[],healthy:SessionHistoryRecord[]=[],warnings:string[]=[];
        const now=opened&&timeout?timeout.currentTime():undefined;
        // Limit simultaneous document reads for large histories.
        for(let i=0;i<entries.length;i+=16){
            const batch=await Promise.all(entries.slice(i,i+16).map(async ({name:id})=>{
                const previous=known.get(id);
                const action=now&&timeout?snapshotRecordAction(previous,now,timeout.minutes):'read';
                if(previous&&action==='reuse')return value(previous);
                const child=access.paths.join(directory,id);
                if(await access.inspect(child)!=='directory')return errors(id+': session directory unavailable');
                if(previous&&action==='probe'){
                    // Expired is not immutable: a late result (or missing metadata)
                    // must cause a fresh read. No document opens for abandoned sessions.
                    if(await canReuseExpired(access,child,previous))return value(previous);
                }
                const [metadata,result]=await Promise.all([read(child,id,'session.json'),read(child,id,'result.json')]);
                const decoded=decodeSessionHistory(id,isErrors(metadata)?undefined:metadata.value,isErrors(result)?undefined:result.value);
                const issues=[...(isErrors(metadata)?metadata.errors:[]),...(isErrors(result)?result.errors:[]),...(decoded.warnings??[])];
                return {...decoded,warnings:issues};
            }));
            for(const entry of batch){
                warnings.push(...(entry.warnings??[]));
                if(isErrors(entry))warnings.push(...entry.errors);
                else{
                    const row=projectRecord(entry.value);
                    rows.push(row);
                    if(!entry.warnings?.length)healthy.push(row);
                }
            }
        }
        if(opened&&now&&Number.isFinite(now.getTime())&&!snapshotUnchanged(prior,healthy))
            await opened.publish({version:1,capturedAt:now.toISOString(),records:healthy}).catch(()=>undefined);
        return {...value(rows),...(warnings.length?{warnings:warnings.sort(cmp)}:{})};
    }catch(e){return makeErrorFromException('Read session history',e);}
}
type SessionOrder=Pick<SessionHistoryRecord,'session'|'started'|'completed'>;
const time=(r:SessionOrder)=>r.started??r.completed??(/^\d{4}-\d{2}-\d{2}/.test(r.session)?r.session.slice(0,10)+'T00:00:00Z':'0000-01-01T00:00:00Z');
const sequence=(id:string)=>BigInt(/^\d{4}-\d{2}-\d{2}-(\d+)-/.exec(id)?.[1]??'0');
/** Compare actual recorded times, not directory modification times. For
 * result-only sessions use completion time, then the identifier's date/sequence. */
export function compareSessionHistory(a:SessionOrder,b:SessionOrder):number{
    const order=compareTime(time(b),time(a));if(order)return order;
    const x=sequence(a.session),y=sequence(b.session);
    return x===y?cmp(b.session,a.session):x>y?-1:1;
}
export function selectSessionHistory<T extends SessionHistoryRecord>(records:readonly T[],predicate:(record:T)=>boolean,count:number|null):T[]{
    const ordered=records.filter(predicate).sort(compareSessionHistory);
    return count===null?ordered:ordered.slice(0,count);
}

/** Choose recent session IDs from both session directories and observations.
 * Observation-only sessions remain eligible (recording may have been disabled).
 * Recorded start/completion is authoritative when available; otherwise use
 * observation time for IDs without recorded timestamps. */
export function retainedSessionIds(sessions:readonly SessionHistoryRecord[],observations:readonly import('./observation').Observation[],count:number):ReadonlySet<string>{
    const rows=new Map(sessions.map(r=>[r.session,r] as const));
    const observed=new Map<string,string>();
    for(const r of observations){
        const previous=observed.get(r.session);
        if(previous===undefined||compareTime(r.finishedAt,previous)>0)observed.set(r.session,r.finishedAt);
    }
    for(const [session,completed] of observed){
        const known=rows.get(session);
        if(!known)rows.set(session,{session,started:null,completed,succeeded:null,commandsSucceeded:null,evidenceSucceeded:null,invocation:null});
        else if(known.started===null&&known.completed===null)rows.set(session,{...known,completed});
    }
    return new Set(selectSessionHistory([...rows.values()],()=>true,count).map(r=>r.session));
}

/** Structured session evidence, independent of the filesystem and of any
 * task/patch projection. Large logs and failure reports are not history data.
 * Returned documents are read-only evidence. History may reuse immutable completed rows;
 * direct document reads observe current file revisions. */
export interface SessionDataAccess {
    history(root:string,options?:SessionHistoryReadOptions):Promise<ErrorsOr<readonly SessionHistoryRecord[]>>;
    invocation(root:string,session:string):Promise<unknown>;
    activity(root:string,session:string,includeActive:boolean,includeEvents?:boolean):Promise<SessionActivity>;
    invocationIds(root:string,session:string):Promise<readonly string[]>;
    invocationMetadata(root:string,session:string,invocation:string):Promise<unknown>;
    result(root:string,session:string,invocation?:string):Promise<unknown>;
    plan(root:string,session:string,invocation?:string):Promise<unknown>;
}
export interface SessionActivity {
    readonly active:boolean;
    readonly events:readonly unknown[];
}

/** Filesystem-backed adapter using injected operations (including path syntax).
 * Optional evidence is absent when unreadable; history retains its diagnostics.
 * JSONL may contain a partial trailing event, so decode complete lines separately.
 * A domain-owned pure projection applies only to history rows, including reused rows. */
export function filesystemSessionData(access:SessionHistoryAccess,store?:SessionHistorySnapshotStore,projectRecord?:(row:SessionHistoryRecord)=>SessionHistoryRecord):SessionDataAccess{
    const read=memoisedDocuments(access);
    const directory=async(root:string,id:string,invocation?:string):Promise<string|undefined>=>{
        if(!validObservationSession(id)||invocation!==undefined&&!/^\d+-[A-Za-z0-9_-]+$/.test(invocation))return undefined;
        let parent=await sessionsDirectory(access,root);
        if(!parent)return undefined;
        for(const part of [id,...(invocation===undefined?[]:['invocations',invocation])]){
            parent=access.paths.join(parent,part);
            if(await access.inspect(parent)!=='directory')return undefined;
        }
        return parent;
    };
    const document=async(root:string,id:string,name:DocumentName,invocation?:string):Promise<unknown>=>{
        try{
            const parent=await directory(root,id,invocation);
            if(!parent)return undefined;
            const result=await read(parent,id,name);
            return isErrors(result)?undefined:result.value;
        }catch{return undefined;}
    };
    return {
        history:(root,options)=>readHistory(access,root,read,store,options,projectRecord),
        invocation:(root,id)=>readInvocation(access,root,id,read),
        activity:async(root,id,includeActive,includeEvents=true)=>{
            try{
                const parent=await directory(root,id);
                if(!parent)return {active:false,events:[]};
                const active=includeActive&&await access.inspect(access.paths.join(parent,'.active'))==='file';
                const path=access.paths.join(parent,'events.jsonl'),events:unknown[]=[];
                if(includeEvents&&await access.inspect(path)==='file'){
                    for(const line of new TextDecoder().decode(await access.readBytes(path)).split('\n')){
                        try{events.push(JSON.parse(line));}catch{/* Partial or malformed event. */}
                    }
                }
                return {active,events};
            }catch{return {active:false,events:[]};}
        },
        invocationIds:async(root,id)=>{
            try{
                const parent=await directory(root,id);
                if(!parent)return [];
                const child=access.paths.join(parent,'invocations');
                if(await access.inspect(child)!=='directory')return [];
                return (await access.list(child)).filter(e=>e.kind==='directory'&&/^\d+-[A-Za-z0-9_-]+$/.test(e.name)).map(e=>e.name);
            }catch{return [];}
        },
        invocationMetadata:(root,id,invocation)=>document(root,id,'invocation.json',invocation),
        result:(root,id,invocation)=>document(root,id,'result.json',invocation),
        plan:(root,id,invocation)=>document(root,id,'plan.json',invocation)
    };
}
