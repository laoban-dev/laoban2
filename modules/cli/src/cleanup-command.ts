import {join,relative,isAbsolute,sep} from 'node:path';
import {findWorkspaceRoot,resolveProjectDirectory} from '@laoban/config-discovery';
import type {LocalFileAccess} from '@laoban/config-discovery';
import {directoryContentsForWalking,emptyRules,findEmptyDirectories,gitFilter,isProjectMarker,matchingFileName,noFilter,walkDirectory} from '@laoban/directory-walker';
import {deletionPlan} from '@laoban/execution';
import type {FileAccess} from '@laoban/execution';
import {errors,isErrors,makeErrorFromException,value} from '@laoban/errors';
import type {ErrorsOr} from '@laoban/errors';
import type {EntryKind,ReadTextFile} from '@laoban/filesystem';
import {debugMessage,logMessage,withMetrics,withProfiling} from '@laoban/observability';
import type {ExecutionContext,Output} from '@laoban/observability';
import {reportOutcome} from '@laoban/command-support';

export type Removal = readonly [path:string,kind:EntryKind];
export type CleanupAccess=FileAccess & {readonly readText:ReadTextFile};
export interface CleanOptions {readonly directory?:string;readonly dryRun?:boolean}
export interface CleanEmptyOptions {readonly directory?:string;readonly all?:boolean;readonly nuke?:boolean}
const show=(root:string,path:string)=>relative(root,path).split(sep).join('/');
const reservedHistory=['sessions','profile','status','results'] as const;

/** A plan consists of precise, postorder non-recursive removals. It is
 * completely acquired before any mutation. Invalid state is an error. */
export async function planOperationalCleanup(access:CleanupAccess,root:string):Promise<ErrorsOr<readonly Removal[]>>{
    try{
        const marker=join(root,'.laoban');
        if(await access.inspect(root)!=='directory'||await access.inspect(marker)!=='directory')
            return errors('Not an ordinary workspace marker directory: '+marker);
        const filter=gitFilter(path=>access.readText(join(root,path)));
        const logs=await walkDirectory(async path=>{
            const entries=await access.list(join(root,path));
            // Do not enter independent child checkouts or workspace histories.
            return path&&entries.some(e=>isProjectMarker(e.name))?{files:[],directories:[]}:directoryContentsForWalking(entries);
        },async(rules,path,contents)=>{
            const decision=await filter(rules,path,contents);
            return {...decision,keepFiles:contents.files.filter(name=>name==='.log'),
                descendInto:decision.descendInto.filter(name=>!isProjectMarker(name))};
        },matchingFileName('.log'),emptyRules);
        const plan:Removal[]=logs.map(path=>[join(root,path),'file']);
        for(const name of reservedHistory){
            const path=join(marker,name),kind=await access.inspect(path);
            if(kind===undefined)continue;
            if(kind!=='directory')return errors('Refusing to remove non-directory operational history: '+path);
            const tree=await deletionPlan(access,path);
            if(isErrors(tree))return tree;
            plan.push(...tree.value);
        }
        return value(plan);
    }catch(e){return makeErrorFromException('Plan operational cleanup',e);}
}

export interface EmptyCleanupPlan {readonly directories:readonly string[];readonly removals:readonly Removal[]}
/** Reuse the generic bottom-up selector and the file executor's checked
 * deletion planner. Hidden subtrees are not selection candidates, but are
 * preflighted before a containing directory may be deleted. */
export async function planEmptyCleanup(access:CleanupAccess,root:string,all:boolean):Promise<ErrorsOr<EmptyCleanupPlan>>{
    try{
        if(await access.inspect(root)!=='directory')return errors('Not an ordinary cleanup directory: '+root);
        const read=(path:string)=>access.list(join(root,path));
        const candidates=all?await findEmptyDirectories(read,noFilter,undefined):
            await findEmptyDirectories(read,gitFilter(path=>access.readText(join(root,path))),emptyRules);
        const directories=candidates.map(path=>join(root,path)),removals:Removal[]=[];
        for(const path of directories){
            const tree=await deletionPlan(access,path);
            if(isErrors(tree))return tree;
            // Hidden subtrees may contain independent projects: do not erase
            // them just because the parent appears to have no visible content.
            if(tree.value.some(([entry])=>isProjectMarker(entry.split(sep).at(-1)!)))
                return errors('Refusing hidden Git or Laoban project metadata in removal tree: '+path);
            removals.push(...tree.value);
        }
        return value({directories,removals});
    }catch(e){return makeErrorFromException('Plan empty directory cleanup',e);}
}

/** Recheck all ancestor kinds before mutation: a changed path is not a
 * licence to traverse a substituted link. Like file:rmDir, this assumes
 * the caller is not concurrently changing the tree; not a filesystem lock. */
export async function applyCleanup(access:CleanupAccess,root:string,plan:readonly Removal[],dryRun:boolean):Promise<ErrorsOr<void>>{
    if(dryRun)return value(undefined);
    try{
        const inspected=new Map<string,EntryKind|undefined>();
        const inspect=async(path:string)=>{
            if(!inspected.has(path))inspected.set(path,await access.inspect(path));
            return inspected.get(path);
        };
        for(const [path,kind] of plan){
            const offset=relative(root,path);
            if(!offset||offset==='..'||offset.startsWith('..'+sep)||isAbsolute(offset))return errors('Removal outside cleanup root: '+path);
            let parent=root;
            for(const part of offset.split(sep).slice(0,-1)){
                if(await inspect(parent)!=='directory')return errors('Cleanup parent is no longer an ordinary directory: '+parent);
                parent=join(parent,part);
            }
            if(await inspect(parent)!=='directory')return errors('Cleanup parent is no longer an ordinary directory: '+parent);
            if(kind==='other'||await inspect(path)!==kind)return errors('Cleanup entry changed since planning or is special: '+path);
        }
        for(const [path,kind] of plan)await access.remove(path,kind);
        return value(undefined);
    }catch(e){return makeErrorFromException('Apply cleanup',e);}
}

export async function cleanCommand(context:ExecutionContext,error:Output,files:LocalFileAccess,access:CleanupAccess,cwd:()=>string,options:CleanOptions):Promise<void>{
    const root=reportOutcome(await findWorkspaceRoot(files,options.directory??cwd()),error);
    const plan=reportOutcome(await planOperationalCleanup(access,root),error);
    if(options.dryRun)for(const [path] of plan)logMessage(context,show(root,path));
    else reportOutcome(await applyCleanup(access,root,plan,false),error);
}

export async function cleanEmptyCommand(context:ExecutionContext,error:Output,files:LocalFileAccess,access:CleanupAccess,cwd:()=>string,options:CleanEmptyOptions):Promise<void>{
    const run=async()=>{
        const root=reportOutcome(await resolveProjectDirectory(files,options.directory??cwd()),error);
        debugMessage(context,'clean',()=> 'Scanning for empty directories under '+root);
        const plan=reportOutcome(await planEmptyCleanup(access,root,!!options.all),error);
        logMessage(context,'Cleanup root: '+root);
        logMessage(context,options.all?'Including ignored directories':'Respecting .gitignore (use --all to include ignored directories)');
        logMessage(context,options.nuke?'Removing':'Dry run: would remove');
        for(const path of plan.directories)logMessage(context,show(root,path));
        reportOutcome(await applyCleanup(access,root,plan.removals,!options.nuke),error);
        logMessage(context,plan.directories.length+(options.nuke?' directories removed.':
            ' directories selected. Use '+(options.all?'--all --nuke':'--nuke')+' to delete them.'));
    };
    await withProfiling(context.clock,context.profiling('clean'),'admin.clean-empty',
        withMetrics(context.metrics('clean'),'admin.clean-empty',()=>true,run))();
}
