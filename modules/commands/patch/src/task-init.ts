import {canonicaliseConfiguration,discoverConfiguration,isDocumentObject,orderedContributions,workspaceMarker} from '@laoban/config-discovery';
import type {LocalFileAccess,StructuredFileFormats} from '@laoban/config-discovery';
import {reportOutcome} from '@laoban/command-support';
import type {Handover} from './delivery/package';

type Source={readonly type:'file';readonly path:string}|
    {readonly type:'google-doc';readonly title:string;readonly url:string}|
    {readonly type:'text';readonly text:string};
interface TaskInit {readonly prompt:string;readonly sections:ReadonlyMap<string,readonly Source[]>}
export interface TaskIdentity {readonly project:string;readonly id:string;readonly title:string}

const nonblank=(x:unknown):x is string=>typeof x==='string'&&x.trim().length>0;
const singleLine=(x:unknown):x is string=>nonblank(x)&&!/[\x00-\x1f\x7f]/.test(x);
const only=(v:Record<string,unknown>,keys:readonly string[])=>Object.keys(v).every(k=>keys.includes(k));
const googleDoc=(url:unknown):url is string=>singleLine(url)&&/^https:\/\/docs\.google\.com\/document\/d\/[A-Za-z0-9_-]+(?:\/[A-Za-z0-9/_-]*)?(?:[?#][^\s]*)?$/.test(url);
const safePath=(path:unknown):path is string=>singleLine(path)&&!/[\\:*?"<>|]/.test(path)&&
    path.split('/').every(p=>p!==''&&p!=='.'&&p!=='..'&&p.toLowerCase()!=='.git'&&p.toLowerCase()!=='node_modules');

function sourceAt(raw:unknown,where:string):Source{
    if(isDocumentObject(raw)){
        if(raw.type==='file'&&safePath(raw.path)&&only(raw,['type','path']))return {type:'file',path:raw.path};
        if(raw.type==='text'&&nonblank(raw.text)&&only(raw,['type','text']))return {type:'text',text:raw.text};
        if(raw.type==='google-doc'&&singleLine(raw.title)&&googleDoc(raw.url)&&only(raw,['type','title','url']))
            return {type:'google-doc',title:raw.title,url:raw.url};
    }
    throw Error(where+': expected file (project-relative path), google-doc (title and HTTPS Google Docs URL), or text (text)');
}

/** Use the existing canonical configuration graph and parent order. Each named
 * list adds context in parent-first order; the nearest prompt overrides earlier prompts. */
export async function loadTaskInit(files:LocalFileAccess,root:string,formats:StructuredFileFormats):Promise<TaskInit>{
    const path=workspaceMarker(files.paths,root,'init.yaml');
    const graph=reportOutcome(await discoverConfiguration(files,path,formats),()=>{});
    const canonical=reportOutcome(canonicaliseConfiguration(graph),()=>{});
    const sections=new Map<string,Source[]>();
    let prompt:string|undefined;
    for(const [file] of orderedContributions(canonical)){
        const doc=graph.fragments.get(file)!.value;
        if(!isDocumentObject(doc))throw Error(file+': expected init configuration object');
        for(const [name,raw] of Object.entries(doc)){
            if(name==='parents')continue;
            if(name==='prompt'){
                if(!nonblank(raw))throw Error(file+': prompt must be non-empty text');
                prompt=raw;continue;
            }
            if(!singleLine(name)||!Array.isArray(raw))throw Error(file+': '+name+' must be a list of context sources');
            sections.set(name,[...(sections.get(name)??[]),...raw.map((item,index)=>sourceAt(item,file+': '+name+'['+index+']'))]);
        }
    }
    if(prompt===undefined)throw Error(path+': prompt is required in the effective configuration');
    return {prompt,sections};
}

function interpolate(template:string,task:TaskIdentity):string{
    const values=new Map([['project',task.project],['task',task.title],['taskId',task.id]]);
    return template.replace(/\$\{([^}]+)\}/g,(_,name:string)=>{
        const replacement=values.get(name);
        if(replacement===undefined)throw Error('Unknown init.yaml prompt variable: '+name);
        return replacement;
    });
}

const member=(path:string,text:string)=>({path,bytes:new TextEncoder().encode(text)});
const prefix='.laoban/handover/';
export async function taskHandover(files:LocalFileAccess,root:string,init:TaskInit,task:TaskIdentity,extra?:string):Promise<{prompt:string;handover:Handover}>{
    const lines=[interpolate(init.prompt,task).trim(),'',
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
            const path=files.paths.join(root,source.path);
            if(await (files.inspectEntry??files.inspect)(path)!=='file')throw Error('Task context file not found or not an ordinary file: '+source.path);
            const canonical=files.pathIdentity(await files.canonicalPath(path));
            const relative=files.paths.relative(rootIdentity,canonical);
            if(!relative||files.paths.isAbsolute(relative)||relative==='..'||relative.startsWith('..'+files.paths.sep))
                throw Error('Task context file escapes project: '+source.path);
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
