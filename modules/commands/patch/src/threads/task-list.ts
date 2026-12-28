import {historyTable} from '@laoban/command-history';
import {mergeThreadViews,parseThreads} from './registry';
import type {ThreadReader,ThreadRecord} from './registry';

export type ListedTask=Pick<ThreadRecord,'id'|'title'|'state'>;

/** Lifecycle, not delivery or verification state. */
export function orderedTasks(threads:readonly ListedTask[]):ListedTask[]{
    return threads.map(({id,title,state})=>({id,title,state})).sort((a,b)=>
        Number(a.state==='closed')-Number(b.state==='closed')||
        a.title.localeCompare(b.title)||a.id.localeCompare(b.id));
}

export async function readTaskList(access:Pick<ThreadReader,'readThreads'|'threads'>,root:string,gitDirectory?:string):Promise<ListedTask[]>{
    const registry=parseThreads(await access.readThreads(root,gitDirectory));
    return orderedTasks(mergeThreadViews(registry,await access.threads(root)));
}

export function formatTaskList(tasks:readonly ListedTask[],json=false):string{
    if(json)return JSON.stringify(tasks,null,2)+'\n';
    const section=(state:ListedTask['state'],title:string):string[]=>{
        const rows=tasks.filter(t=>t.state===state);
        return rows.length?[`${title} (${rows.length})\n`+historyTable([['TASK','ID'],...rows.map(t=>[t.title,t.id])])]:[];
    };
    const sections=[...section('active','Live tasks'),...section('closed','Closed tasks')];
    return sections.length?sections.join('\n'):'No development tasks.\n';
}
