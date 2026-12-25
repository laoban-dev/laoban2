import type {LabelledGraph} from '@laoban/graph';
import {createReadiness} from './readiness';
import type {Completion,KeyOrder,TerminalState} from './readiness';
import {createWorkQueue} from './queue';
export * from './readiness';
export * from './queue';

export const validWorkerCount=(count:number):boolean=>Number.isSafeInteger(count)&&count>0;
export interface SchedulerOptions<K extends string>{
    readonly workers:number;
    readonly compare?:KeyOrder<K>;
    readonly signal?:AbortSignal;
}
export interface TaskContext {readonly exclusive:boolean}
export type TaskVisitor<K,N,R>=(key:K,node:N,signal:AbortSignal,context:TaskContext)=>Promise<Completion<R>>;

/** Local pull worker pool. No generations, script policies or filesystem.
 * Expected failures are Completion values. Unexpected rejection stops new
 * claims, signals cooperative cancellation and joins all running visitors
 * before propagating the first failure. */
export async function runDag<K extends string,N,E,R>(graph:LabelledGraph<K,N,E>,options:SchedulerOptions<K>,visit:TaskVisitor<K,N,R>):Promise<ReadonlyMap<K,TerminalState<R>>>{
    if(!validWorkerCount(options.workers))throw new Error('Worker count must be a positive safe integer');
    const readiness=createReadiness<K,R>(graph,options.compare);
    const queue=createWorkQueue<K>(),controller=new AbortController();
    const stop=(reason:unknown)=>{
        if(controller.signal.aborted)return;
        controller.abort(reason);queue.close();
    };
    const external=()=>stop(options.signal?.reason);
    options.signal?.addEventListener('abort',external,{once:true});
    try{
        if(options.signal?.aborted)external();
        controller.signal.throwIfAborted();
        if(readiness.finished)return readiness.terminalStates();
        // Counts include keys delivered to a waiting worker but not yet claimed.
        let ready=readiness.roots.length,running=0;
        for(const key of readiness.roots)queue.add(key);
        const worker=async()=>{
            try{
                while(!controller.signal.aborted){
                    const key=await queue.take();
                    if(key===undefined||controller.signal.aborted)return;
                    // A ready key can never be blocked: all its prerequisites
                    // have released it, including any ancestors.
                    const exclusive=ready===1&&running===0;
                    readiness.claim(key);ready--;running++;
                    const completion=await visit(key,graph.nodes.get(key)!,controller.signal,{exclusive});
                    if(controller.signal.aborted)return;
                    running--;
                    const nextKeys=readiness.complete(key,completion);ready+=nextKeys.length;
                    for(const next of nextKeys)queue.add(next);
                    if(readiness.finished)queue.close();
                }
            }catch(error){stop(error);}
        };
        await Promise.all(Array.from({length:Math.min(options.workers,graph.nodes.size)},worker));
        controller.signal.throwIfAborted();
        return readiness.terminalStates();
    }finally{options.signal?.removeEventListener('abort',external);}
}
