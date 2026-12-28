import type {Output} from '@laoban/observability';
import {id,nonblank} from '../delivery/validation';
import {threadViews,saveThread} from './registry';
import type {ThreadReader,ThreadWriter,ThreadRecord,ThreadView} from './registry';

export type ThreadAction='start'|'close'|'reopen';
export function nextThreadRecord(existing:ThreadView|undefined,thread:string,action:ThreadAction,title?:string):ThreadRecord {
    if(action==='start'&&existing)throw Error('Thread already exists; use patch thread reopen if closed');
    if(action!=='start'&&!existing)throw Error('Unknown development thread: '+thread);
    return {id:thread,title:title??existing?.title??thread,state:action==='close'?'closed':'active',...(existing?.check?{check:existing.check}:{}),...(existing?.deliveryFile?{deliveryFile:existing.deliveryFile}:{})};
}
/** Exact IDs take precedence over literal, case-insensitive titles. */
export function selectTaskThread(threads:readonly ThreadView[],selector:string):ThreadView{
    const existing=threads.find(t=>t.id===selector);
    if(existing)return existing;
    const matches=threads.filter(t=>t.title.toLowerCase()===selector.toLowerCase());
    if(matches.length>1)throw Error('Ambiguous task title: '+selector+'; use one of these thread IDs: '+matches.map(t=>t.id).join(', '));
    if(!matches.length)throw Error('Unknown development thread: '+selector);
    return matches[0]!;
}

export async function changeThread(a:ThreadReader & ThreadWriter,root:string,output:Output,thread:string,action:ThreadAction,title?:string,gitDirectory?:string,selection:'id'|'id-or-title'='id'){
    const byTitle=selection==='id-or-title'&&action!=='start';
    if((!byTitle&&!id(thread))||(title!==undefined&&!nonblank(title)))throw Error('Invalid development thread ID or title');
    const threads=await threadViews(a,root,gitDirectory);
    const existing=byTitle?selectTaskThread(threads,thread):threads.find(t=>t.id===thread);
    const next=nextThreadRecord(existing,existing?.id??thread,action,title);
    await saveThread(a,root,next,gitDirectory);output('Thread '+next.id+': '+next.state+'\n');
}
