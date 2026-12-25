import {graphKeyTypeclass} from '@laoban/graph';
import type {LabelledGraph} from '@laoban/graph';
import {topologicalSort} from '@laoban/topological-sort';

export type DependencyDisposition='release'|'block';
export interface Completion<R>{readonly disposition:DependencyDisposition;readonly result:R}
export type TaskState<R> =
    {readonly kind:'waiting';readonly remaining:number}
    |{readonly kind:'ready'|'running'|'blocked'}
    |{readonly kind:'completed';readonly result:R};
export type TerminalState<R>=Extract<TaskState<R>,{kind:'completed'}>|{readonly kind:'blocked'};
type Phase='waiting'|'ready'|'running'|'completed'|'blocked';
export type KeyOrder<K>=(a:K,b:K)=>number;

/** Mutable per-invocation readiness. Counters and adjacency are indexed
 * arrays. All transitions are synchronous, with no executor or await inside.
 * The immutable input graph is never modified. */
export interface Readiness<K extends string,R>{
    readonly roots:readonly K[];
    readonly unfinishedCount:number;
    readonly finished:boolean;
    claim(key:K):void;
    complete(key:K,completion:Completion<R>):K[];
    snapshot():ReadonlyMap<K,TaskState<R>>;
    terminalStates():ReadonlyMap<K,TerminalState<R>>;
}
export function createReadiness<K extends string,R>(graph:LabelledGraph<K,unknown,unknown>,compare?:KeyOrder<K>):Readiness<K,R>{
    const checked=topologicalSort(graphKeyTypeclass(graph),[...graph.nodes.keys()]);
    if('errors' in checked)throw new Error(checked.errors.join('; '));
    const keys=[...graph.nodes.keys()].sort(compare);
    const indexes=new Map(keys.map((key,i)=>[key,i]));
    const remaining=keys.map(key=>graph.outgoing.get(key)!.size);
    const downstream=keys.map(key=>[...graph.incoming.get(key)!.keys()].map(k=>indexes.get(k)!).sort((a,b)=>a-b));
    const phases:Phase[]=remaining.map(n=>n===0?'ready':'waiting');
    const results=new Array<R|undefined>(keys.length);
    let unfinished=keys.length;
    const roots=keys.filter((_,i)=>phases[i]==='ready');
    function index(key:K):number{
        const index=indexes.get(key);
        if(index===undefined)throw new Error('Unknown task: '+key);
        return index;
    }
    function claim(key:K):void{
        const i=index(key);
        if(phases[i]!=='ready')throw new Error('Cannot claim '+key+' in phase '+phases[i]);
        phases[i]='running';
    }
    function complete(key:K,completion:Completion<R>):K[]{
        const i=index(key);
        if(phases[i]!=='running')throw new Error('Cannot complete '+key+' in phase '+phases[i]);
        if(completion.disposition!=='release'&&completion.disposition!=='block')throw new Error('Invalid completion disposition');
        phases[i]='completed';results[i]=completion.result;unfinished--;
        const ready:K[]=[];
        if(completion.disposition==='release'){
            for(const next of downstream[i]!){
                if(phases[next]==='blocked')continue;
                // A live dependant cannot already be ready/running until
                // this prerequisite has completed exactly once.
                if(phases[next]!=='waiting')throw new Error('Invalid prerequisite transition');
                remaining[next]=remaining[next]!-1;
                if(remaining[next]===0){phases[next]='ready';ready.push(keys[next]!);}
            }
        }else{
            // Mark on discovery, not after visiting children. Convergent
            // hard failures and diamonds cannot revisit blocked subgraphs.
            const pending:number[]=[];
            const block=(next:number)=>{
                if(phases[next]==='blocked')return;
                if(phases[next]!=='waiting')throw new Error('Cannot block non-waiting dependant');
                phases[next]='blocked';unfinished--;pending.push(next);
            };
            for(const next of downstream[i]!)block(next);
            while(pending.length)for(const next of downstream[pending.pop()!]!)block(next);
        }
        return ready;
    }
    function snapshot():ReadonlyMap<K,TaskState<R>>{
        return new Map(keys.map((key,i)=>{
            const kind=phases[i]!;
            const state:TaskState<R>=kind==='waiting'?{kind,remaining:remaining[i]!}:kind==='completed'?{kind,result:results[i] as R}:{kind};
            return [key,state];
        }));
    }
    function terminalStates():ReadonlyMap<K,TerminalState<R>>{
        if(unfinished!==0)throw new Error('Readiness is not finished');
        return new Map(keys.map((key,i)=>[key,phases[i]==='blocked'?{kind:'blocked'}:{kind:'completed',result:results[i] as R}]));
    }
    return {roots,
        get unfinishedCount(){return unfinished;},
        get finished(){return unfinished===0;},
        claim,complete,snapshot,terminalStates
    };
}
