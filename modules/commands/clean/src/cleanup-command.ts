import {findWorkspaceRoot,resolveProjectDirectory} from '@laoban/config-discovery';
import type {LocalFileAccess} from '@laoban/config-discovery';
import {directoryContentsForWalking,emptyRules,findEmptyDirectories,gitFilter,isProjectMarker,matchingFileName,noFilter,walkDirectory} from '@laoban/directory-walker';
import {deletionPlan} from '@laoban/execution';
import type {FileAccess} from '@laoban/execution';
import {errors,isErrors,makeErrorFromException,value} from '@laoban/errors';
import type {ErrorsOr} from '@laoban/errors';
import type {EntryKind,ReadTextFile,ReadBinaryFile} from '@laoban/filesystem';
import {debugMessage,logMessage,withMetrics,withProfiling} from '@laoban/observability';
import type {ExecutionContext,Output} from '@laoban/observability';
import {retainedSessionIds,readObservationFiles,decodeStatus,decodeProfile,validObservationSession} from '@laoban/session';
import type {Observation,ObservationFile,SessionDataAccess} from '@laoban/session';
import {reportOutcome} from '@laoban/command-support';

export type Removal = readonly [path:string,kind:EntryKind];
export type CleanupAccess=FileAccess & {readonly readText:ReadTextFile;readonly readBytes:ReadBinaryFile;readonly replaceText:(path:string,text:string)=>Promise<void>};
export interface CleanOptions {readonly directory?:string;readonly dryRun?:boolean;readonly last?:string;readonly full?:boolean}
export interface CleanEmptyOptions {readonly directory?:string;readonly all?:boolean;readonly nuke?:boolean}
const show=(access:CleanupAccess,root:string,path:string)=>access.paths.relative(root,path).split(access.paths.sep).join('/');
const reservedHistory=['sessions','profile','status','results','cache'] as const;
const defaultRetention=10;
export interface HistoryRewrite {readonly path:string;readonly original:string;readonly text:string;readonly removed:number}
export interface RetainedCleanupPlan {readonly removals:readonly Removal[];readonly rewrites:readonly HistoryRewrite[]}
function retentionCount(options:CleanOptions):ErrorsOr<number|null>{
    if(options.full)return options.last===undefined?value(null):errors('--full cannot be combined with --last');
    if(options.last===undefined)return value(defaultRetention);
    const n=Number(options.last);
    return /^\d+$/.test(options.last)&&Number.isSafeInteger(n)&&n>0?value(n):errors('--last must be a positive integer');
}
/** An active session may still append status/profile or publish logs. Refuse
 * cleanup rather than delete underneath it; callers must not run concurrently. */
async function checkOperationalDirectories(access:CleanupAccess,root:string):Promise<ErrorsOr<void>>{
    const marker=access.paths.join(root,'.laoban');
    if(await access.inspect(root)!=='directory'||await access.inspect(marker)!=='directory')
        return errors('Not an ordinary workspace marker directory: '+marker);
    for(const name of reservedHistory){
        const path=access.paths.join(marker,name),kind=await access.inspect(path);
        if(kind===undefined)continue;
        if(kind!=='directory')return errors('Refusing to remove non-directory operational history: '+path);
        if(name==='sessions')for(const entry of await access.list(path)){
            if(entry.kind==='directory'&&validObservationSession(entry.name)&&
                await access.inspect(access.paths.join(path,entry.name,'.active'))!==undefined)
                return errors('Refusing cleanup while a session is active: '+entry.name);
        }
    }
    return value(undefined);
}
/** Partial cleanup retains one coherent set of session IDs across both history
 * streams. Unknown files and latest-only convenience results/logs are untouched. */
export async function planRetainedCleanup(access:CleanupAccess,sessionData:SessionDataAccess,root:string,count:number):Promise<ErrorsOr<RetainedCleanupPlan>>{
    try{
        if(!Number.isSafeInteger(count)||count<1)return errors('Retention count must be a positive integer');
        const checked=await checkOperationalDirectories(access,root);if(isErrors(checked))return checked;
        const marker=access.paths.join(root,'.laoban');
        const sessions=await sessionData.history(root,{bypassSnapshot:true});if(isErrors(sessions))return sessions;
        const status=await readObservationFiles(access,marker,'status',decodeStatus);if(isErrors(status))return status;
        const profile=await readObservationFiles(access,marker,'profile',decodeProfile);if(isErrors(profile))return profile;
        const files:readonly ObservationFile<Observation>[]=[...status.value,...profile.value];
        const keep=retainedSessionIds(sessions.value,files.flatMap(f=>f.records.map(r=>r.record)),count);
        const removals:Removal[]=[],rewrites:HistoryRewrite[]=[];
        const cache=access.paths.join(marker,'cache');
        const cacheKind=await access.inspect(cache);
        if(cacheKind!==undefined){
            if(cacheKind!=='directory')return errors('Refusing to remove non-directory operational history: '+cache);
            const tree=await deletionPlan(access,cache);if(isErrors(tree))return tree;
            removals.push(...tree.value);
        }
        for(const session of sessions.value){
            if(keep.has(session.session))continue;
            const dir=access.paths.join(marker,'sessions',session.session);
            if(await access.inspect(dir)!=='directory')return errors('Session directory changed: '+dir);
            const tree=await deletionPlan(access,dir);if(isErrors(tree))return tree;
            removals.push(...tree.value);
        }
        // Legacy session-sharded history can be deleted as an entire expired
        // shard; current and flat JSONL files are compacted record by record.
        const expiredShards=new Set<string>();
        for(const name of ['profile','status']){
            const folder=access.paths.join(marker,name);
            if(await access.inspect(folder)===undefined)continue;
            for(const entry of await access.list(folder)){
                if(entry.kind==='directory'&&validObservationSession(entry.name)&&!keep.has(entry.name)){
                    const dir=access.paths.join(folder,entry.name);
                    const tree=await deletionPlan(access,dir);if(isErrors(tree))return tree;
                    removals.push(...tree.value);expiredShards.add(dir);
                }
            }
        }
        for(const file of files){
            if(expiredShards.has(access.paths.dirname(file.path)))continue;
            const retained=file.records.filter(r=>keep.has(r.record.session));
            if(retained.length===file.records.length)continue;
            if(!retained.length)removals.push([file.path,'file']);
            else rewrites.push({path:file.path,original:file.text,text:retained.map(r=>r.row).join('\n')+(file.text.endsWith('\n')?'\n':''),
                removed:file.records.length-retained.length});
        }
        return value({removals,rewrites});
    }catch(e){return makeErrorFromException('Plan retained history cleanup',e);}
}

/** A plan consists of precise, postorder non-recursive removals. It is
 * completely acquired before any mutation. Invalid state is an error. */
export async function planOperationalCleanup(access:CleanupAccess,root:string):Promise<ErrorsOr<readonly Removal[]>>{
    try{
        const marker=access.paths.join(root,'.laoban');
        const checked=await checkOperationalDirectories(access,root);if(isErrors(checked))return checked;
        const filter=gitFilter(path=>access.readText(access.paths.join(root,path)));
        const logs=await walkDirectory(async path=>{
            const entries=await access.list(access.paths.join(root,path));
            // Do not enter independent child checkouts or workspace histories.
            return path&&entries.some(e=>isProjectMarker(e.name))?{files:[],directories:[]}:directoryContentsForWalking(entries);
        },async(rules,path,contents)=>{
            const decision=await filter(rules,path,contents);
            return {...decision,keepFiles:contents.files.filter(name=>name==='.log'),
                descendInto:decision.descendInto.filter(name=>!isProjectMarker(name))};
        },matchingFileName('.log'),emptyRules);
        const plan:Removal[]=logs.map(path=>[access.paths.join(root,path),'file']);
        for(const name of reservedHistory){
            const path=access.paths.join(marker,name),kind=await access.inspect(path);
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
        const read=(path:string)=>access.list(access.paths.join(root,path));
        const candidates=all?await findEmptyDirectories(read,noFilter,undefined):
            await findEmptyDirectories(read,gitFilter(path=>access.readText(access.paths.join(root,path))),emptyRules);
        const directories=candidates.map(path=>access.paths.join(root,path)),removals:Removal[]=[];
        for(const path of directories){
            const tree=await deletionPlan(access,path);
            if(isErrors(tree))return tree;
            // Hidden subtrees may contain independent projects: do not erase
            // them just because the parent appears to have no visible content.
            if(tree.value.some(([entry])=>isProjectMarker(entry.split(access.paths.sep).at(-1)!)))
                return errors('Refusing hidden Git or Laoban project metadata in removal tree: '+path);
            removals.push(...tree.value);
        }
        return value({directories,removals});
    }catch(e){return makeErrorFromException('Plan empty directory cleanup',e);}
}

/** Recheck all ancestor kinds before mutation: a changed path is not a
 * licence to traverse a substituted link. Like file:rmDir, this assumes
 * the caller is not concurrently changing the tree; not a filesystem lock. */
export async function applyCleanup(access:CleanupAccess,root:string,plan:readonly Removal[],dryRun:boolean,rewrites:readonly HistoryRewrite[]=[]):Promise<ErrorsOr<void>>{
    if(dryRun)return value(undefined);
    try{
        const inspected=new Map<string,EntryKind|undefined>();
        const inspect=async(path:string)=>{
            if(!inspected.has(path))inspected.set(path,await access.inspect(path));
            return inspected.get(path);
        };
        for(const [path,kind] of [...plan,...rewrites.map(r=>[r.path,'file'] as const)]){
            const offset=access.paths.relative(root,path);
            if(!offset||offset==='..'||offset.startsWith('..'+access.paths.sep)||access.paths.isAbsolute(offset))return errors('Removal outside cleanup root: '+path);
            let parent=root;
            for(const part of offset.split(access.paths.sep).slice(0,-1)){
                if(await inspect(parent)!=='directory')return errors('Cleanup parent is no longer an ordinary directory: '+parent);
                parent=access.paths.join(parent,part);
            }
            if(await inspect(parent)!=='directory')return errors('Cleanup parent is no longer an ordinary directory: '+parent);
            if(kind==='other'||await inspect(path)!==kind)return errors('Cleanup entry changed since planning or is special: '+path);
        }
        for(const rewrite of rewrites)
            if(new TextDecoder('utf-8',{fatal:true}).decode(await access.readBytes(rewrite.path))!==rewrite.original)
                return errors('History changed since cleanup planning: '+rewrite.path);
        for(const rewrite of rewrites)await access.replaceText(rewrite.path,rewrite.text);
        for(const [path,kind] of plan)await access.remove(path,kind);
        return value(undefined);
    }catch(e){return makeErrorFromException('Apply cleanup',e);}
}

export async function cleanCommand(context:ExecutionContext,error:Output,files:LocalFileAccess,access:CleanupAccess,sessionData:SessionDataAccess,cwd:()=>string,options:CleanOptions):Promise<void>{
    const count=reportOutcome(retentionCount(options),error);
    const root=reportOutcome(await findWorkspaceRoot(files,options.directory??cwd()),error);
    const plan:RetainedCleanupPlan=count===null?{removals:reportOutcome(await planOperationalCleanup(access,root),error),rewrites:[]}
        :reportOutcome(await planRetainedCleanup(access,sessionData,root,count),error);
    if(options.dryRun){
        for(const [path] of plan.removals)logMessage(context,show(access,root,path));
        for(const rewrite of plan.rewrites)logMessage(context,'compact '+show(access,root,rewrite.path)+' (remove '+rewrite.removed+' records)');
    }else{
        reportOutcome(await checkOperationalDirectories(access,root),error);
        reportOutcome(await applyCleanup(access,root,plan.removals,false,plan.rewrites),error);
    }
}

export async function cleanEmptyCommand(context:ExecutionContext,error:Output,files:LocalFileAccess,access:CleanupAccess,cwd:()=>string,options:CleanEmptyOptions):Promise<void>{
    const run=async()=>{
        const root=reportOutcome(await resolveProjectDirectory(files,options.directory??cwd()),error);
        debugMessage(context,'clean',()=> 'Scanning for empty directories under '+root);
        const plan=reportOutcome(await planEmptyCleanup(access,root,!!options.all),error);
        logMessage(context,'Cleanup root: '+root);
        logMessage(context,options.all?'Including ignored directories':'Respecting .gitignore (use --all to include ignored directories)');
        logMessage(context,options.nuke?'Removing':'Dry run: would remove');
        for(const path of plan.directories)logMessage(context,show(access,root,path));
        reportOutcome(await applyCleanup(access,root,plan.removals,!options.nuke),error);
        logMessage(context,plan.directories.length+(options.nuke?' directories removed.':
            ' directories selected. Use '+(options.all?'--all --nuke':'--nuke')+' to delete them.'));
    };
    await withProfiling(context.clock,context.profiling('clean'),'admin.clean-empty',
        withMetrics(context.metrics('clean'),'admin.clean-empty',()=>true,run))();
}

/** Compose the existing deletion planner and checked, non-recursive apply
 * operation for other explicit maintenance commands. Use their snapshot listings
 * for preflight; native entries are rechecked by applyCleanup before mutation. */
export const nativeRemovalAccess=(access:CleanupAccess)=>({
    planTree:(path:string,files:LocalFileAccess)=>{
        if(!files.readDirectoryEntries)throw Error('Removal planning requires directory listings');
        return deletionPlan({...access,list:files.readDirectoryEntries},path);
    },
    apply:(root:string,plan:readonly Removal[])=>applyCleanup(access,root,plan,false)
});
