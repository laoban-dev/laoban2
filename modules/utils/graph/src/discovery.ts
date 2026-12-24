import {isErrors, flattenArrayOfErrorsOr, mapErrorsOr} from '@laoban/errors'
import type {ErrorsOr} from '@laoban/errors'

export interface FragmentSource<T> {
    fetch(name: string): Promise<ErrorsOr<T>>
    resolve(declaring: string, reference: string): Promise<ErrorsOr<string>>
    references(fragment: T): ErrorsOr<readonly string[]>
}

export interface Reference { readonly reference: string; readonly resolved: string }
export interface Fragment<T> { readonly value: T; readonly references: readonly Reference[] }
export interface DiscoveredGraph<T> { readonly root: string; readonly fragments: ReadonlyMap<string, Fragment<T>> }

/** Names are canonical identities supplied by the source. Acquire once, even on cycles. */
export async function discoverAll<T>(source: FragmentSource<T>, root: string): Promise<ErrorsOr<DiscoveredGraph<T>>> {
    const fragments = new Map<string, Fragment<T>>(), warnings: string[] = []
    const pending = [{name:root, path:[] as string[]}]
    while (pending.length) {
        const {name,path} = pending.pop()!
        if (fragments.has(name)) continue
        const chain = [...path,name]
        const fail = (issues: string[]) => ({errors:issues.map(issue=>chain.join(' -> ')+': '+issue),warnings})
        const acquired = await source.fetch(name)
        warnings.push(...acquired.warnings ?? [])
        if (isErrors(acquired)) return fail(acquired.errors)
        const refs = source.references(acquired.value)
        warnings.push(...refs.warnings ?? [])
        if (isErrors(refs)) return fail(refs.errors)
        const references: Reference[] = [], seen = new Set<string>()
        for (const reference of refs.value) {
            const resolved = await source.resolve(name,reference)
            warnings.push(...resolved.warnings ?? [])
            if (isErrors(resolved)) return fail(resolved.errors.map(e=>reference+': '+e))
            if (seen.has(resolved.value)) warnings.push(name+': repeated reference '+reference+' resolves to '+resolved.value)
            seen.add(resolved.value)
            references.push({reference,resolved:resolved.value})
        }
        fragments.set(name,{value:acquired.value,references})
        for (const edge of [...references].reverse()) pending.push({name:edge.resolved,path:chain})
    }
    return {value:{root,fragments},...(warnings.length?{warnings}:{})}
}
export function traverseFragments<A,B>(graph: DiscoveredGraph<A>, f:(name:string, value:A)=>ErrorsOr<B>):ErrorsOr<DiscoveredGraph<B>> {
    return mapErrorsOr(flattenArrayOfErrorsOr([...graph.fragments].map(([name,node])=>
        mapErrorsOr(f(name,node.value),value=>[name,{...node,value}] as const))),entries=>({root:graph.root,fragments:new Map(entries)}))
}
/** DFS postorder, deliberately NOT alphabetical/generational: declaration order is precedence. */
export function dependencyOrder<T>(graph:DiscoveredGraph<T>):ErrorsOr<string[]> {
    const completed = new Set<string>(), active = new Set<string>(), order:string[] = []
    const stack = [{name:graph.root,next:0}]
    while (stack.length) {
        const frame = stack[stack.length-1]!, node = graph.fragments.get(frame.name)
        if (!node) return {errors:['Missing graph fragment '+frame.name]}
        active.add(frame.name)
        const edge = node.references[frame.next++]
        if (!edge) {stack.pop(); active.delete(frame.name); completed.add(frame.name); order.push(frame.name); continue}
        if (active.has(edge.resolved)) return {errors:['Dependency cycle: '+[...stack.map(f=>f.name),edge.resolved].join(' -> ')]}
        if (!completed.has(edge.resolved)) stack.push({name:edge.resolved,next:0})
    }
    return {value:order}
}
export function renderTree<T>(graph:DiscoveredGraph<T>, label:(name:string)=>string, keep:(source:string,target:string)=>boolean=()=>true):string {
    const seen=new Set<string>(), active=new Set<string>(), lines:string[]=[]
    const visit=(name:string,prefix:string,branch:string)=>{
        const cycle=active.has(name), shared=seen.has(name), node=graph.fragments.get(name)
        lines.push(prefix+branch+label(name)+(cycle?' (cycle)':shared?' (shared)':!node?' (missing)':''))
        if(cycle||shared||!node)return
        seen.add(name);active.add(name)
        const children=node.references.filter(e=>keep(name,e.resolved))
        const next=prefix+(branch==='├─ '?'│  ':branch==='└─ '?'   ':'')
        children.forEach((e,i)=>visit(e.resolved,next,i===children.length-1?'└─ ':'├─ '))
        active.delete(name)
    }
    visit(graph.root,'','');return lines.join('\n')+'\n'
}
