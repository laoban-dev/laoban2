/** FIFO, unbounded by anything except the finite DAG. Empty/open waits;
 * closed/drained terminates. A worker pulls, never receives an unsolicited
 * assignment. All queue transitions are synchronous before the promise
 * resolves, avoiding lost wakeups in the JavaScript event loop. */
export class WorkQueue<K extends string>{
    private items:K[]=[];
    private head=0;
    private waiters:((key:K|undefined)=>void)[]=[];
    private closed=false;
    add(key:K):void{
        if(this.closed)throw new Error('Cannot publish to a closed queue');
        const waiting=this.waiters.shift();
        if(waiting)waiting(key);else this.items.push(key);
    }
    take():Promise<K|undefined>{
        if(this.head<this.items.length){
            const item=this.items[this.head++]!;
            if(this.head===this.items.length){this.items=[];this.head=0;}
            return Promise.resolve(item);
        }
        if(this.closed)return Promise.resolve(undefined);
        return new Promise(resolve=>this.waiters.push(resolve));
    }
    close():void{
        if(this.closed)return;
        this.closed=true;
        for(const waiting of this.waiters)waiting(undefined);
        this.waiters=[];
    }
}
