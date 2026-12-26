// Diagnostic-only wrapper for native Node process boundaries. Never imported
// by the production CLI or ordinary test runs.
import childProcess from 'node:child_process';
import {syncBuiltinESMExports} from 'node:module';
import {promisify} from 'node:util';
import type {Clock,Profiling} from '../../modules/utils/observability/src';

type Callable=(...args:unknown[])=>unknown;
type NativeMethod='exec'|'execFile'|'spawn'|'fork'|'execSync'|'execFileSync'|'spawnSync';
const methods:readonly NativeMethod[]=['exec','execFile','spawn','fork','execSync','execFileSync','spawnSync'];
const gitVerbs=new Set('add apply branch bundle cat-file checkout clone commit config diff diff-index fetch for-each-ref hash-object init log ls-files merge-base merge-file patch-id read-tree reset restore rev-list rev-parse show status symbolic-ref tag update-index update-ref worktree write-tree'.split(' '));
const gitOptionsWithValue=new Set(['-C','-c','--git-dir','--work-tree','--namespace','--config-env']);
const executable=(name:unknown)=>typeof name==='string'?name.split(/[\\/]/).at(-1)?.replace(/\.(exe|cmd|bat)$/i,'').toLowerCase():undefined;

function gitVerb(args:unknown):string{
    if(!Array.isArray(args))return 'other';
    for(let i=0;i<args.length;i++){
        const arg:unknown=args[i];
        if(typeof arg!=='string')return 'other';
        if(gitOptionsWithValue.has(arg)){i++;continue;}
        if(arg.startsWith('-'))continue;
        return gitVerbs.has(arg)?arg:'other';
    }
    return 'other';
}
const knownExecutable=(name:unknown)=>{
    const program=executable(name);
    return program===executable(process.execPath)||program==='node'?'node':program==='git'?'git':
        program==='pnpm'?'pnpm':program==='npm'?'npm':'other';
};
const shellLabel=(command:unknown)=>{
    // Record only a bounded category, never raw commands, arguments or paths.
    const first=typeof command==='string'?command.trim().match(/^(?:"([^"]+)"|'([^']+)'|([^\s]+))/):undefined;
    return 'shell.'+knownExecutable(first?.[1]??first?.[2]??first?.[3]);
};
export function processLabel(method:NativeMethod,args:readonly unknown[]):string{
    if(method==='fork')return 'node.fork';
    if(method==='exec'||method==='execSync')return shellLabel(args[0]);
    const options=Array.isArray(args[1])?args[2]:args[1];
    if(options&&typeof options==='object'&&'shell' in options&&options.shell)return shellLabel(args[0]);
    const name=knownExecutable(args[0]);
    if(name==='git')return 'git.'+gitVerb(args[1]);
    if(name==='node'&&Array.isArray(args[1])&&args[1].some((arg:unknown)=>typeof arg==='string'&&/(?:[\\/]modules[\\/]cli[\\/]src[\\/]index\.ts|[\\/]test-support[\\/]entry\.cjs)$/.test(arg)))return 'node.laoban';
    return name+'.process';
}

const childOf=(result:unknown):childProcess.ChildProcess|undefined=>{
    if(result instanceof childProcess.ChildProcess)return result;
    if(result&&typeof result==='object'&&'child' in result&&result.child instanceof childProcess.ChildProcess)return result.child;
    return undefined;
};

/** Install only inside a deliberately profiled test process. Preserve return
 * values, callbacks, synchronous exceptions and promisified execFile.child.
 * ESM named imports and CommonJS imports see the same wrappers. */
export function installProcessProfiler(clock:Pick<Clock,'monotonicNanoseconds'>,profiling:Profiling):()=>void{
    if(!profiling.enabled)return ()=>{};
    const native=childProcess as unknown as Record<NativeMethod,Callable>;
    const originals=new Map<NativeMethod,Callable>();
    let depth=0;
    const wrap=(method:NativeMethod,original:Callable):Callable=>function(this:unknown,...args:unknown[]){
        if(depth)return Reflect.apply(original,this,args);
        const name=processLabel(method,args),start=clock.monotonicNanoseconds();
        const finish=()=>profiling.report(name,clock.monotonicNanoseconds()-start);
        depth++;
        try{
            const result:unknown=Reflect.apply(original,this,args);
            const child=childOf(result);
            if(child)child.once('close',finish);
            else finish();
            return result;
        }catch(error){finish();throw error;}
        finally{depth--;}
    };
    for(const method of methods){
        const original=native[method],wrapped=wrap(method,original);
        originals.set(method,original);
        const custom:unknown=Object.getOwnPropertyDescriptor(original,promisify.custom)?.value;
        if(typeof custom==='function')Object.defineProperty(wrapped,promisify.custom,{value:wrap(method,custom as Callable)});
        native[method]=wrapped;
    }
    syncBuiltinESMExports();
    return ()=>{
        for(const [method,original] of originals)native[method]=original;
        syncBuiltinESMExports();
    };
}
