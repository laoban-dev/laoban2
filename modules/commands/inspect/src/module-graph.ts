import {compileSelection,linkKinds,matchesOwnedModule,moduleLocation,workspaceModuleGraph} from '@laoban/module-discovery'
import type {PathOperations} from '@laoban/config-discovery'
import type {ModuleGraph,ModuleSelection,LinkKind} from '@laoban/module-discovery'
import {cyclicComponents,reduceAcyclicGraph} from '@laoban/topological-sort'
import {debugMessage,withMetrics,withProfiling} from '@laoban/observability'
import type {ExecutionContext,Output} from '@laoban/observability'
import {isValue} from '@laoban/errors'
import type {ListingOptions,LoadProject} from './module-listing'
import {reportOutcome} from '@laoban/command-support'

/** Commander normalizes --no-reduction to reduction=false. */
export interface ModuleGraphOptions extends ListingOptions {readonly reduction?: boolean}
const slash = (path:string) => path.replace(/\\/g,'/')
const displayPath = (paths:PathOperations,root:string,path:string):string => {
    const rel = paths.relative(root,path)
    return slash(paths.isAbsolute(rel)||rel==='..'||rel.startsWith('..'+paths.sep) ? path : rel||'.')
}
const kindNames = (kinds:ReadonlySet<LinkKind>): LinkKind[] => linkKinds.filter(kind=>kinds.has(kind))

/** Selection projects sources only. Counts, SCCs and target edges come from the entire graph. */
export function moduleGraphView(paths:PathOperations,root:string, selection:ModuleSelection, graph:ModuleGraph) {
    const modules = [...graph.nodes].filter(([,owned])=>matchesOwnedModule(selection,owned.project,owned.module))
        .map(([name,owned])=>({
            name,project:owned.project.name,projectDirectory:displayPath(paths,root,owned.project.directory),
            directory:displayPath(paths,root,paths.join(owned.project.directory,...owned.module.directory.split('/'))),
            file:displayPath(paths,root,moduleLocation(paths,owned)),component:owned.module.component,language:owned.module.language,description:owned.module.description,
            dependencies:[...graph.outgoing.get(name)!].map(([target,kinds])=>({target,kinds:kindNames(kinds)}))
        }))
    const cycles = cyclicComponents(graph).map(members=>{
        const memberSet = new Set(members)
        const edges = members.flatMap(source=>[...graph.outgoing.get(source)!].filter(([target])=>memberSet.has(target))
            .map(([target,kinds])=>({source,target,kinds:kindNames(kinds)})))
        return {modules:members,edges}
    })
    return {root:slash(root),moduleCount:graph.nodes.size,selectedModuleCount:modules.length,modules,cycles}
}
export type ModuleGraphView = ReturnType<typeof moduleGraphView>

export function renderGraph(view:ModuleGraphView,json:boolean):string {
    if (json) return JSON.stringify(view)+'\n'
    return ['Workspace: '+view.root,'Modules: '+view.selectedModuleCount+'/'+view.moduleCount,
        ...view.modules.flatMap(module=>[
            module.name+'  [project: '+module.project+']  '+module.directory,
            ...module.dependencies.map(dep=>'  -> '+dep.target+' ['+dep.kinds.join(', ')+']')
        ]),
        ...(view.cycles.length ? ['Cycles (workspace):',...view.cycles.flatMap(cycle=>[
            '  '+cycle.modules.join(', '),
            ...cycle.edges.map(edge=>'    '+edge.source+' -> '+edge.target+' ['+edge.kinds.join(', ')+']')
        ])] : ['Cycles (workspace): none'])
    ].join('\n')+'\n'
}

export async function inspectModuleGraph(paths:PathOperations,context:ExecutionContext,errorOutput:Output,load:LoadProject,cwd:()=>string,options:ModuleGraphOptions):Promise<void> {
    const selection = reportOutcome(compileSelection(options),errorOutput)
    const directory = options.directory ?? cwd()
    debugMessage(context,'files',()=> 'Loading workspace for module graph from '+directory)
    const loaded = await withProfiling(context.clock,context.profiling('files'),'module-graph.load',
        withMetrics(context.metrics('files'),'module-graph.load',isValue,load))(directory)
    const project = reportOutcome(loaded,errorOutput)
    const constructed = await withProfiling(context.clock,context.profiling('module-graph'),'module-graph.construct',
        withMetrics(context.metrics('module-graph'),'module-graph.construct',isValue,async()=>workspaceModuleGraph(paths,project)))()
    debugMessage(context,'module-graph',()=> 'Constructed module graph: '+(isValue(constructed)?constructed.value.nodes.size+' modules':'failed'))
    const graph = reportOutcome(constructed,errorOutput)
    const view = options.reduction===false ? graph : reportOutcome(reduceAcyclicGraph(graph),errorOutput)
    context.output(renderGraph(moduleGraphView(paths,project.definition.identity.directory,selection,view),!!options.json))
}
