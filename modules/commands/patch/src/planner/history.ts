/** A snapshot of HEAD's ancestry acquired by an adapter, not an I/O service. */
export interface RevisionHistory {
    readonly head:string;
    readonly complete:boolean;
    readonly commits?:readonly {readonly revision:string;readonly message:string}[];
    readonly revisions:readonly {readonly revision:string;readonly parents:readonly string[]}[];
}
export function revisionAncestry(history:RevisionHistory){
    const parents=new Map(history.revisions.map(r=>[r.revision,r.parents])),cache=new Map<string,Set<string>>();
    const ancestors=(revision:string):ReadonlySet<string>=>{
        const found=cache.get(revision);if(found)return found;
        const seen=new Set<string>(),pending=[revision];
        while(pending.length){const current=pending.pop()!;if(seen.has(current))continue;
            seen.add(current);pending.push(...(parents.get(current)??[]));}
        cache.set(revision,seen);return seen;
    };
    return {ancestors,contains:(before:string,after:string)=>ancestors(after).has(before)};
}
