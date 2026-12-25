import {renderYamlView} from './yaml-view'
import {authoredView,canonicalView,canonicaliseConfiguration,discoverConfiguration,effectiveView,findConfigFile,isDocumentObject,mergedView,readLocalDocument,reducedEdges,resolveProjectDirectory,resolveSelectedScripts,selectContributions,treeData} from '@laoban/config-discovery'
import type {LocalFileAccess,PathOperations,StructuredFileFormats} from '@laoban/config-discovery'
import {standardExecutorSyntax} from '@laoban/script-config'
import type {ExecutorSyntax} from '@laoban/script-config'
import {renderTree} from '@laoban/graph'
import {errors,isValue} from '@laoban/errors'
import {debugMessage,withMetrics,withProfiling} from '@laoban/observability'
import type {ExecutionContext,Output} from '@laoban/observability'
import {reportOutcome} from '@laoban/command-support'

export interface ConfigOptions {directory?:string;file?:string;json?:boolean;reduction?:boolean;stage?:string;context?:string}
const stages=['fragments','canonical','merged','effective']
const display=(paths:PathOperations,root:string,path:string)=>{
    const r=paths.relative(root,path)
    return (paths.isAbsolute(r)||r==='..'||r.startsWith('..'+paths.sep)?path:r).replace(/\\/g,'/')
}
export async function inspectConfig(context:ExecutionContext,error:Output,files:LocalFileAccess,cwd:()=>string,operation:'tree'|'view',options:ConfigOptions,formats:StructuredFileFormats,syntax:ExecutorSyntax=standardExecutorSyntax):Promise<void>{
    const paths=files.paths;
    const stage=options.stage??'canonical'
    if(operation==='view'&&!stages.includes(stage))reportOutcome(errors('Expected fragments, canonical, merged or effective'),error)
    if(options.context!==undefined&&(operation!=='view'||!['merged','effective'].includes(stage)))reportOutcome(errors('--context is only supported with --stage merged or effective'),error)
    if(options.file?.includes('://'))reportOutcome(errors('URL acquisition is unsupported: '+options.file),error)
    const start=reportOutcome(await resolveProjectDirectory(files,options.directory??cwd()),error)
    const file=options.file===undefined?reportOutcome(await findConfigFile(files,start),error):paths.resolve(start,options.file)
    debugMessage(context,'config',()=> 'Acquiring configuration '+file)
    const graph=reportOutcome(await withProfiling(context.clock,context.profiling('config'),'config.acquire',
        withMetrics(context.metrics('config'),'config.acquire',isValue,()=>discoverConfiguration(files,file,formats)))(),error)
    const directory=paths.dirname(graph.root),root=paths.basename(directory)==='.laoban'?paths.dirname(directory):directory
    const label=(name:string)=>display(paths,root,name)
    const emit=(v:unknown)=>context.output(options.json?JSON.stringify(v)+'\n':renderYamlView(paths,v,formats,error))
    if(operation==='tree'){
        const keep=options.reduction===false?()=>true:reportOutcome(reducedEdges(graph),error)
        if(options.json)emit(treeData(graph,label,keep));else context.output(renderTree(graph,label,keep))
        return
    }
    if(stage==='fragments'){emit(authoredView(graph,label));return}
    const canonical=reportOutcome(await withProfiling(context.clock,context.profiling('config'),'config.canonical',
        withMetrics(context.metrics('config'),'config.canonical',isValue,async()=>canonicaliseConfiguration(graph,syntax)))(),error)
    if(stage==='canonical'){emit(canonicalView(canonical,label));return}
    const dictionary=options.context===undefined?{}:reportOutcome(await readLocalDocument(paths,files.readBytes,paths.resolve(start,options.context),formats),error)
    if(!isDocumentObject(dictionary)){reportOutcome(errors('Expected a context object: '+options.context),error);return}
    const selected=reportOutcome(selectContributions(dictionary,canonical),error)
    if(stage==='merged')emit(mergedView(selected,label))
    else emit(effectiveView(selected,reportOutcome(resolveSelectedScripts(syntax,selected),error),label))
}
