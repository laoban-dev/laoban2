import {interpolateTaskPrompt,resolveTaskContextFile} from '@laoban/config-discovery';
import type {LocalFileAccess,TaskInit,TaskIdentity} from '@laoban/config-discovery';
import type {Handover} from './delivery/package';
export {loadTaskInit} from '@laoban/config-discovery';
export type {TaskIdentity} from '@laoban/config-discovery';

const member=(path:string,text:string)=>({path,bytes:new TextEncoder().encode(text)});
const prefix='.laoban/handover/';
export async function taskHandover(files:LocalFileAccess,root:string,init:TaskInit,task:TaskIdentity,extra?:string):Promise<{prompt:string;handover:Handover}>{
    const lines=[interpolateTaskPrompt(init.prompt,task).trim(),'',
        'Task identity (use exactly this project and thread for every delivery):',
        'Project: '+task.project,'Thread ID: '+task.id,'Thread title: '+task.title,
        'Use the revision from .laoban/review.json as the delivery baseline. Follow the supplied delivery instructions.',''];
    const members: {path:string;bytes:Uint8Array}[]=[];
    const seen=new Set<string>();
    const rootIdentity=files.pathIdentity(await files.canonicalPath(root));
    for(const [section,sources] of init.sections){
        lines.push('## '+section);
        for(const source of sources){
            if(source.type==='text'){lines.push(source.text.trim());continue;}
            if(source.type==='google-doc'){
                lines.push('Read Google Docs: '+source.title+' — '+source.url);continue;
            }
            const path=await resolveTaskContextFile(files,root,rootIdentity,source.path);
            // Include explicitly requested files even if ordinary review rules omit them.
            const archivePath=prefix+'context/'+source.path;
            if(!seen.has(archivePath)){
                members.push({path:archivePath,bytes:await files.readBytes(path)});
                seen.add(archivePath);
            }
            lines.push('Read the attached file: '+archivePath);
        }
        lines.push('');
    }
    if(extra)lines.push(extra,'');
    const prompt=lines.join('\n').trimEnd()+'\n';
    members.push(member(prefix+'FOR_AI.md',prompt),
        member(prefix+'task.json',JSON.stringify({version:1,project:task.project,thread:{id:task.id,title:task.title}},null,2)+'\n'));
    return {prompt,handover:{members}};
}

export function taskId(title:string):string{
    return title.normalize('NFKD').replace(/[\u0300-\u036f]/g,'').toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-+|-+$/g,'').slice(0,80).replace(/-+$/,'');
}
