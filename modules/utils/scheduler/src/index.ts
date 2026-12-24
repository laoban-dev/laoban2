import type {LabelledGraph} from 'laoban-graph';
import {Readiness} from './readiness.js';
import type {Completion,KeyOrder,TerminalState} from './readiness.js';
import {WorkQueue} from './queue.js';
export * from './readiness.js';
export * from './queue.js';

export const validWorkerCount=(count:number):boolean=>Number.isSafeInteger(count)&&count>0;
export interface SchedulerOptions<K extends string>{
    readonly workers:number;
    readonly compare?:KeyOrder<K>;
    readonly signal?:AbortSignal;
}
export type TaskVisitor<K,N,R>=(key:K,node:N,signal:AbortSignal)=>Promise<Completion<R>>;

/** Local pull worker pool. No generations, script policies or filesystem.
 * Expected failures are Completion values. Unexpected rejection stops new
 * claims, signals cooperative cancellation and joins all running visitors
 * before propagating the first failure. */
export async function runDag<K extends string,N,E,R>(graph:LabelledGraph<K,N,E>,options:SchedulerOptions<K>,visit:TaskVisitor<K,N,R>):Promise<ReadonlyMap<K,TerminalState<R>>>{
    if(!validWorkerCount(options.workers))throw new Error('Worker count must be a positive safe integer');
    const readiness=new Readiness<K,R>(graph,options.compare);
    const queue=new WorkQueue<K>(),controller=new AbortController();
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
        for(const key of readiness.roots)queue.add(key);
        const worker=async()=>{
            try{
                while(!controller.signal.aborted){
                    const key=await queue.take();
                    if(key===undefined||controller.signal.aborted)return;
                    // A ready key can never be blocked: all its prerequisites
                    // have released it, including any ancestors.
                    readiness.claim(key);
                    const completion=await visit(key,graph.nodes.get(key)!,controller.signal);
                    if(controller.signal.aborted)return;
                    for(const next of readiness.complete(key,completion))queue.add(next);
                    if(readiness.finished)queue.close();
                }
            }catch(error){stop(error);}
        };
        await Promise.all(Array.from({length:Math.min(options.workers,graph.nodes.size)},worker));
        controller.signal.throwIfAborted();
        return readiness.terminalStates();
    }finally{options.signal?.removeEventListener('abort',external);}
}
