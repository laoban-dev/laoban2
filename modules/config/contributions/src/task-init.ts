import {canonicaliseConfiguration,discoverConfiguration,orderedContributions} from './contributions';
import {isDocumentObject} from './documents';
import {workspaceMarker} from './workspace';
import type {LocalFileAccess} from './workspace';
import type {StructuredFileFormats} from './structured-formats';
import {valueOrThrow} from '@laoban/errors';

type Source={readonly type:'file';readonly path:string}|
    {readonly type:'google-doc';readonly title:string;readonly url:string}|
    {readonly type:'text';readonly text:string};
export interface TaskInit {readonly prompt:string;readonly sections:ReadonlyMap<string,readonly Source[]>}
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
    const graph=valueOrThrow(await discoverConfiguration(files,path,formats));
    const canonical=valueOrThrow(canonicaliseConfiguration(graph));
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

export function interpolateTaskPrompt(template:string,task:TaskIdentity):string{
    const values=new Map([['project',task.project],['task',task.title],['taskId',task.id]]);
    return template.replace(/\$\{([^}]+)\}/g,(_,name:string)=>{
        const replacement=values.get(name);
        if(replacement===undefined)throw Error('Unknown init.yaml prompt variable: '+name);
        return replacement;
    });
}

/** The task and migration commands share the same local context boundary. */
export async function resolveTaskContextFile(files:LocalFileAccess,root:string,rootIdentity:string,sourcePath:string):Promise<string>{
    const path=files.paths.join(root,sourcePath);
    if(await (files.inspectEntry??files.inspect)(path)!=='file')throw Error('Task context file not found or not an ordinary file: '+sourcePath);
    const canonical=files.pathIdentity(await files.canonicalPath(path));
    const relative=files.paths.relative(rootIdentity,canonical);
    if(!relative||files.paths.isAbsolute(relative)||relative==='..'||relative.startsWith('..'+files.paths.sep))
        throw Error('Task context file escapes project: '+sourcePath);
    return path;
}

/** Read-only prerequisite check, without creating a thread or an archive. */
export async function validateTaskInit(files:LocalFileAccess,root:string,formats:StructuredFileFormats,project:string):Promise<void>{
    const init=await loadTaskInit(files,root,formats);
    interpolateTaskPrompt(init.prompt,{project,id:'migration-check',title:'Migration check'});
    const rootIdentity=files.pathIdentity(await files.canonicalPath(root));
    for(const sources of init.sections.values())for(const source of sources)
        if(source.type==='file')await files.readBytes(await resolveTaskContextFile(files,root,rootIdentity,source.path));
}
