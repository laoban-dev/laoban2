import {exact,id,nonblank,sha} from '../delivery/validation';

export interface ThreadReader {
    readThreads(root:string,gitDirectory?:string):Promise<unknown>;
    threads(root:string):Promise<readonly string[]>;
    verificationState(root:string,revision:string,gitDirectory?:string):Promise<CheckState|undefined>;
}
export interface ThreadWriter {
    readThreads(root:string,gitDirectory?:string):Promise<unknown>;
    writeThreads(root:string,data:ThreadRegistry,gitDirectory?:string):Promise<void>;
}
export type CheckState='pending'|'passed'|'failed'|'inconclusive';
export interface ThreadRecord {readonly id:string;readonly title:string;readonly state:'active'|'closed';readonly deliveryFile?:string;readonly check?:{readonly revision:string;readonly state:CheckState}}
export interface ThreadRegistry {readonly version:1;readonly threads:readonly ThreadRecord[]}
export interface ThreadView extends ThreadRecord {readonly revision?:string}
export function parseThreads(raw:unknown):ThreadRegistry {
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
export function mergeThreadViews(registry:ThreadRegistry,tags:readonly string[]):ThreadView[] {
    const views=new Map<string,ThreadView>();
    for(const line of tags){const [thread,revision]=line.split('\t');if(id(thread)&&sha(revision))views.set(thread,{id:thread,title:thread,state:'active',revision});}
    for(const t of registry.threads)views.set(t.id,{...t,...(views.get(t.id)?.revision?{revision:views.get(t.id)!.revision}:{})});
    return [...views.values()].sort((a,b)=>a.id.localeCompare(b.id));
}
export async function threadViews(a:ThreadReader,root:string,gitDirectory?:string):Promise<ThreadView[]> {
    const registry=parseThreads(await a.readThreads(root,gitDirectory)),tags=await a.threads(root);
    return Promise.all(mergeThreadViews(registry,tags).map(async t=>{
        if(!t.check)return t;
        const state=await a.verificationState(root,t.check.revision,gitDirectory);
        return state?{...t,check:{revision:t.check.revision,state}}:t;
    }));
}
export async function saveThread(a:ThreadWriter,root:string,record:ThreadRecord,gitDirectory?:string){
    const registry=parseThreads(await a.readThreads(root,gitDirectory));
    await a.writeThreads(root,{version:1,threads:[...registry.threads.filter(t=>t.id!==record.id),record]},gitDirectory);
}
