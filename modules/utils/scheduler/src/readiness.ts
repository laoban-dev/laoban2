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
export class Readiness<K extends string,R>{
    private readonly keys:readonly K[];
    private readonly indexes:ReadonlyMap<K,number>;
    private readonly remaining:number[];
    private readonly downstream:number[][];
    private readonly phases:Phase[];
    private readonly results:(R|undefined)[];
    private unfinished:number;
    readonly roots:readonly K[];
    constructor(graph:LabelledGraph<K,unknown,unknown>,compare?:KeyOrder<K>){
        const checked=topologicalSort(graphKeyTypeclass(graph),[...graph.nodes.keys()]);
        if('errors' in checked)throw new Error(checked.errors.join('; '));
        this.keys=[...graph.nodes.keys()].sort(compare);
        this.indexes=new Map(this.keys.map((key,i)=>[key,i]));
        this.remaining=this.keys.map(key=>graph.outgoing.get(key)!.size);
        this.downstream=this.keys.map(key=>[...graph.incoming.get(key)!.keys()].map(k=>this.indexes.get(k)!).sort((a,b)=>a-b));
        this.phases=this.remaining.map(n=>n===0?'ready':'waiting');
        this.results=new Array<R|undefined>(this.keys.length);
        this.unfinished=this.keys.length;
        this.roots=this.keys.filter((_,i)=>this.phases[i]==='ready');
    }
    get unfinishedCount():number{return this.unfinished;}
    get finished():boolean{return this.unfinished===0;}
    private index(key:K):number{
        const index=this.indexes.get(key);
        if(index===undefined)throw new Error('Unknown task: '+key);
        return index;
    }
    claim(key:K):void{
        const i=this.index(key);
        if(this.phases[i]!=='ready')throw new Error('Cannot claim '+key+' in phase '+this.phases[i]);
        this.phases[i]='running';
    }
    complete(key:K,completion:Completion<R>):K[]{
        const i=this.index(key);
        if(this.phases[i]!=='running')throw new Error('Cannot complete '+key+' in phase '+this.phases[i]);
        if(completion.disposition!=='release'&&completion.disposition!=='block')throw new Error('Invalid completion disposition');
        this.phases[i]='completed';this.results[i]=completion.result;this.unfinished--;
        const ready:K[]=[];
        if(completion.disposition==='release'){
            for(const next of this.downstream[i]!){
                if(this.phases[next]==='blocked')continue;
                // A live dependant cannot already be ready/running until
                // this prerequisite has completed exactly once.
                if(this.phases[next]!=='waiting')throw new Error('Invalid prerequisite transition');
                this.remaining[next]=this.remaining[next]!-1;
                if(this.remaining[next]===0){this.phases[next]='ready';ready.push(this.keys[next]!);}
            }
        }else{
            // Mark on discovery, not after visiting children. Convergent
            // hard failures and diamonds cannot revisit blocked subgraphs.
            const pending:number[]=[];
            const block=(next:number)=>{
                if(this.phases[next]==='blocked')return;
                if(this.phases[next]!=='waiting')throw new Error('Cannot block non-waiting dependant');
                this.phases[next]='blocked';this.unfinished--;pending.push(next);
            };
            for(const next of this.downstream[i]!)block(next);
            while(pending.length)for(const next of this.downstream[pending.pop()!]!)block(next);
        }
        return ready;
    }
    snapshot():ReadonlyMap<K,TaskState<R>>{
        return new Map(this.keys.map((key,i)=>{
            const kind=this.phases[i]!;
            const state:TaskState<R>=kind==='waiting'?{kind,remaining:this.remaining[i]!}:kind==='completed'?{kind,result:this.results[i] as R}:{kind};
            return [key,state];
        }));
    }
    terminalStates():ReadonlyMap<K,TerminalState<R>>{
        if(!this.finished)throw new Error('Readiness is not finished');
        return new Map(this.keys.map((key,i)=>[key,this.phases[i]==='blocked'?{kind:'blocked'}:{kind:'completed',result:this.results[i] as R}]));
    }
}
