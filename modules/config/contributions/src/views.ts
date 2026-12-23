import type {DiscoveredGraph} from 'laoban-graph'
import type {CanonicalConfiguration,CanonicalContribution,ContributionSelection} from './contributions.js'
import {mergeContributions} from './contributions.js'
import type {Scripts} from 'laoban-script-config'
type Label=(name:string)=>string
const references=(label:Label,refs:readonly {reference:string;resolved:string}[])=>refs.map(r=>({reference:r.reference,resolved:label(r.resolved)}))
export function graphView<T>(graph:DiscoveredGraph<T>,label:Label,encode:(v:T)=>unknown){
    return {root:label(graph.root),fragments:Object.fromEntries([...graph.fragments].map(([n,f])=>[label(n),{references:references(label,f.references),value:encode(f.value)}]))}
}
export const authoredView=<T>(graph:DiscoveredGraph<T>,label:Label)=>graphView(graph,label,v=>v)
const contributionView=(c:CanonicalContribution)=>({...c.otherFields,scripts:c.scripts,...(c.inheritedBy===undefined?{}:{inheritedBy:c.inheritedBy})})
export const canonicalView=(c:CanonicalConfiguration,label:Label)=>({...graphView(c.graph,label,contributionView),order:c.order.map(label)})
export const treeData=<T>(graph:DiscoveredGraph<T>,label:Label,keep:(source:string,target:string)=>boolean=()=>true)=>
    ({root:label(graph.root),fragments:Object.fromEntries([...graph.fragments].map(([n,f])=>[label(n),references(label,f.references.filter(r=>keep(n,r.resolved)))]))})
const decisions=(selection:ContributionSelection,label:Label)=>selection.map(d=>({name:label(d.name),included:d.included}))
export const mergedView=(selection:ContributionSelection,label:Label)=>({contributions:decisions(selection,label),scripts:mergeContributions(selection)})
export const effectiveView=(selection:ContributionSelection,scripts:Scripts,label:Label)=>({contributions:decisions(selection,label),scripts})
