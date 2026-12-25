import {errors,value,isErrors,makeErrorFromException} from '@laoban/errors';
import type {ErrorsOr} from '@laoban/errors';
import type {EntryKind,InspectPath,PathOperations,ReadDirectoryEntries} from '@laoban/filesystem';
import {validateRequest} from './index';
import type {Executor,ExecutionResult,OutputSink} from './index';

export interface FileAccess {
    readonly paths:PathOperations;
    readonly inspect:InspectPath;
    readonly list:ReadDirectoryEntries;
    readonly mkdir:(path:string)=>Promise<void>;
    readonly remove:(path:string,kind:EntryKind)=>Promise<void>;
    readonly copy:(source:string,target:string)=>Promise<void>;
    readonly read:(path:string,sink:OutputSink,tail?:number)=>Promise<void>;
}
export type FileOperation=(root:string,args:readonly string[],sink:OutputSink)=>Promise<ErrorsOr<ExecutionResult>>;
const completed=():ErrorsOr<ExecutionResult>=>value({kind:'completed'});
const text=(sink:OutputSink,s:string)=>sink({channel:'stdout',content:new TextEncoder().encode(s)});

/** Portable operation grammar: whole quoted arguments, doubled quotes,
 * literal backslashes, and no shell expansion or globbing. */
export function fileArguments(raw:string):ErrorsOr<string[]>{
    const input=raw.trim();
    if(!input)return value([]);
    if(!input.startsWith('(')||!input.endsWith(')'))return errors('Expected arguments in parentheses');
    const body=input.slice(1,-1);
    if(!body.trim())return value([]);
    const result:string[]=[];let i=0;
    while(i<body.length){
        while(/\s/.test(body[i]??'')&&i<body.length)i++;
        let arg='';
        const quote=body[i];
        if(quote==="'"||quote==='"'){
            i++;let closed=false;
            while(i<body.length){
                const c=body[i++]!;
                if(c===quote){if(body[i]===quote){arg+=quote;i++;}else{closed=true;break;}}else arg+=c;
            }
            if(!closed)return errors('Unclosed quoted file operation argument');
            while(i<body.length&&/\s/.test(body[i]!))i++;
        }else{
            const start=i;while(i<body.length&&body[i]!==',')i++;
            arg=body.slice(start,i).trim();
            if(/[()'"]/.test(arg))return errors('Quote an argument containing parentheses or quotes');
        }
        if(!arg)return errors('Empty file operation argument');
        result.push(arg);
        if(i===body.length)break;
        if(body[i++]!==',')return errors('Expected comma after file operation argument');
        if(!body.slice(i).trim())return errors('Trailing comma in file operation arguments');
    }
    return value(result);
}
interface Target {path:string;kind:EntryKind|undefined;missingParents:string[]}
export function relativeParts(paths:Pick<PathOperations,'windowsIsAbsolute'>,supplied:string,allowRoot=false):ErrorsOr<string[]>{
    const path=supplied.replaceAll('\\','/'),parts=path.split('/').filter(p=>p&&p!=='.');
    if(!path||path.startsWith('/')||paths.windowsIsAbsolute(supplied)||/[<>:"|?*\x00-\x1f]/.test(path)||
        parts.some(p=>p==='..'||/[.\s]$/.test(p)||/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(p)))
        return errors('Expected portable relative path inside working directory: '+supplied);
    return !parts.length&&!allowRoot?errors('Refusing to modify the working directory itself'):value(parts);
}
export async function target(access:FileAccess,root:string,supplied:string,allowRoot=false):Promise<ErrorsOr<Target>>{
    const parts=relativeParts(access.paths,supplied,allowRoot);if(isErrors(parts))return parts;
    if(await access.inspect(root)!=='directory')return errors('Working directory is not an ordinary directory: '+root);
    let path=root,kind:EntryKind|undefined='directory';const missingParents:string[]=[];
    for(let i=0;i<parts.value.length;i++){
        path=access.paths.join(path,parts.value[i]!);
        kind=kind===undefined?undefined:await access.inspect(path);
        if(kind==='symlink'||kind==='other')return errors('Refusing symbolic link or special path: '+path);
        if(i<parts.value.length-1){if(kind==='file')return errors('Path component is not a directory: '+path);if(kind===undefined)missingParents.push(path);}
    }
    return value({path,kind,missingParents});
}
/** Validate the entire tree before deleting any children. Links within the
 * tree are removed as links, never followed. */
export async function deletionPlan(access:FileAccess,directory:string):Promise<ErrorsOr<readonly (readonly [string,EntryKind])[]>>{
    const nodes:(readonly [string,EntryKind])[]=[];
    for(const entry of await access.list(directory)){
        const path=access.paths.join(directory,entry.name);
        if(entry.kind==='other')return errors('Refusing special entry in removal tree: '+path);
        if(entry.kind==='directory'){const child=await deletionPlan(access,path);if(isErrors(child))return child;nodes.push(...child.value);}
        else nodes.push([path,entry.kind]);
    }
    nodes.push([directory,'directory']);return value(nodes);
}
export function portableFileOperations(access:FileAccess):ReadonlyMap<string,FileOperation>{
    const unary=(name:string,fn:(info:Target,sink:OutputSink)=>Promise<ErrorsOr<ExecutionResult>>):FileOperation=>async(root,args,sink)=>{
        if(args.length!==1)return errors(name+' expects exactly one path');
        const info=await target(access,root,args[0]!);return isErrors(info)?info:fn(info.value,sink);
    };
    const rmFile=unary('rmFile',async info=>{
        if(info.kind===undefined)return completed();
        if(info.kind!=='file')return errors('Not a regular file: '+info.path);
        await access.remove(info.path,'file');return completed();
    });
    return new Map<string,FileOperation>([
        ['pwd',async(root,args,sink)=>{if(args.length)return errors('pwd expects no arguments');await text(sink,root+'\n');return completed();}],
        ['listDir',async(root,args,sink)=>{
            if(args.length>1)return errors('listDir expects zero or one directory');
            const info=await target(access,root,args[0]??'.',true);if(isErrors(info))return info;
            if(info.value.kind!=='directory')return errors('Not a directory: '+info.value.path);
            for(const name of (await access.list(info.value.path)).map(e=>e.name).sort())await text(sink,name+'\n');
            return completed();
        }],
        ['mkDir',unary('mkDir',async info=>{
            if(info.kind==='directory')return completed();if(info.kind!==undefined)return errors('Cannot create directory over file: '+info.path);
            for(const path of [...info.missingParents,info.path])await access.mkdir(path);return completed();
        })],
        ['rmDir',unary('rmDir',async info=>{
            if(info.kind===undefined)return completed();if(info.kind!=='directory')return errors('Not a directory: '+info.path);
            const plan=await deletionPlan(access,info.path);if(isErrors(plan))return plan;
            for(const [path,kind] of plan.value)await access.remove(path,kind);return completed();
        })],
        ['rmFile',rmFile],['rm',rmFile],
        ['cat',unary('cat',async(info,sink)=>{if(info.kind!=='file')return errors('Not a regular file: '+info.path);await access.read(info.path,sink);return completed();})],
        ['tail',async(root,args,sink)=>{
            if(args.length<1||args.length>2)return errors('tail expects path and optional line count');
            const count=args.length===2?Number(args[1]):10;
            if(!Number.isSafeInteger(count)||count<0||args.length===2&&!/^\d+$/.test(args[1]!))return errors('tail count must be a nonnegative integer');
            const info=await target(access,root,args[0]!);if(isErrors(info))return info;
            if(info.value.kind!=='file')return errors('Not a regular file: '+info.value.path);await access.read(info.value.path,sink,count);return completed();
        }],
        ['copyFile',async(root,args)=>{
            if(args.length!==2)return errors('copyFile expects source and destination paths');
            const raw=args[0]!;
            if(!access.paths.isAbsolute(raw)&&(/^[A-Za-z]:/.test(raw)||/^[\\/]/.test(raw)))return errors('Invalid copy source: '+raw);
            const source=access.paths.resolve(root,raw);if(await access.inspect(source)!=='file')return errors('Copy source is not a regular file: '+source);
            const info=await target(access,root,args[1]!);if(isErrors(info))return info;
            if(info.value.kind!==undefined)return errors('Copy destination already exists: '+info.value.path);
            if(info.value.missingParents.length)return errors('Copy destination parent is missing');
            await access.copy(source,info.value.path);return completed();
        }]
    ]);
}
export function fileExecutor(access:FileAccess,operations=portableFileOperations(access)):Executor{
    return async(request,sink)=>{
        const valid=validateRequest(access.paths,request);if(isErrors(valid))return valid;
        const match=/^([^\s(]+)([\s\S]*)$/.exec(request.command.trim());
        if(!match)return errors('Expected file operation');
        const operation=operations.get(match[1]!);if(!operation)return errors('Unknown file operation '+match[1]+'; available: '+[...operations.keys()].join(', '));
        const args=fileArguments(match[2]!);if(isErrors(args))return args;
        try{
            if(await access.inspect(request.directory)!=='directory')return errors('Working directory is not an ordinary directory: '+request.directory);
            return await operation(request.directory,args.value,sink);
        }catch(error){return makeErrorFromException('file:'+match[1],error);}
    };
}
