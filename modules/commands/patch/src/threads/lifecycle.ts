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
export async function changeThread(a:ThreadReader & ThreadWriter,root:string,output:Output,thread:string,action:ThreadAction,title?:string,gitDirectory?:string){
    if(!id(thread)||title!==undefined&&!nonblank(title))throw Error('Invalid development thread ID or title');
    const existing=(await threadViews(a,root,gitDirectory)).find(t=>t.id===thread);
    const next=nextThreadRecord(existing,thread,action,title);
    await saveThread(a,root,next,gitDirectory);output('Thread '+thread+': '+next.state+'\n');
}
