import type {Adjacency,LabelledGraph} from '@laoban/graph'
import type {ErrorsOr} from '@laoban/errors'
import {graphKeyTypeclass} from '@laoban/graph'
import {mapErrorsOr} from '@laoban/errors'
import {topologicalSort} from './topological.sort'

/** A vertex is exclusive if every other vertex is transitively before or
 * after it. Port of Haskell dagExclusiveVertices: scan the maximal frontier
 * of each prefix in both directions. O(V+E), no transitive closure sets.
 * Unlike generation size, this accounts for independent long-running work. */
export function exclusiveVertices<K extends string,N,E>(graph:LabelledGraph<K,N,E>):ErrorsOr<ReadonlySet<K>> {
    return mapErrorsOr(topologicalSort(graphKeyTypeclass(graph),[...graph.nodes.keys()]),generations=>{
        const order=generations.flat()
        const scan=(adjacency:Adjacency<K,E>,keys:readonly K[])=>{
            const frontier=new Set<K>(),exclusive=new Set<K>()
            for(const key of keys){
                const size=frontier.size,required=adjacency.get(key)!
                let removed=0
                for(const prerequisite of required.keys())if(frontier.delete(prerequisite))removed++
                if(removed===size)exclusive.add(key)
                frontier.add(key)
            }
            return exclusive
        }
        const before=scan(graph.outgoing,order),after=scan(graph.incoming,[...order].reverse())
        return new Set([...before].filter(key=>after.has(key)))
    })
}
