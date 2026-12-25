/** FIFO, unbounded by anything except the finite DAG. Empty/open waits;
 * closed/drained terminates. A worker pulls, never receives an unsolicited
 * assignment. All queue transitions are synchronous before the promise
 * resolves, avoiding lost wakeups in the JavaScript event loop. */
export interface WorkQueue<K extends string>{
    add(key:K):void;
    take():Promise<K|undefined>;
    close():void;
}
export function createWorkQueue<K extends string>():WorkQueue<K>{
    let items:K[]=[];
    let head=0;
    let waiters:((key:K|undefined)=>void)[]=[];
    let closed=false;
    function add(key:K):void{
        if(closed)throw new Error('Cannot publish to a closed queue');
        const waiting=waiters.shift();
        if(waiting)waiting(key);else items.push(key);
    }
    function take():Promise<K|undefined>{
        if(head<items.length){
            const item=items[head++]!;
            if(head===items.length){items=[];head=0;}
            return Promise.resolve(item);
        }
        if(closed)return Promise.resolve(undefined);
        return new Promise(resolve=>waiters.push(resolve));
    }
    function close():void{
        if(closed)return;
        closed=true;
        for(const waiting of waiters)waiting(undefined);
        waiters=[];
    }
    return {add,take,close};
}
