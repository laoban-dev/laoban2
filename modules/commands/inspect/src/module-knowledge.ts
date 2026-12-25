import {renderYamlView} from './yaml-view';
import type {PathOperations,StructuredFileFormats} from '@laoban/config-discovery';
import {compileSelection, importantVariables, moduleContexts, normalPath, resolveModuleScripts} from '@laoban/module-discovery';
import type {LoadedWorkspace, ModuleContext} from '@laoban/module-discovery';
import {isValue, flattenArrayOfErrorsOr, mapErrorsOr} from '@laoban/errors';
import type {ErrorsOr} from '@laoban/errors';
import {debugMessage, withMetrics, withProfiling} from '@laoban/observability';
import type {ExecutionContext, Output} from '@laoban/observability';
import type {ListingOptions} from './module-listing';
import {reportOutcome} from '@laoban/command-support';

export type LoadWorkspace = (directory: string) => Promise<ErrorsOr<LoadedWorkspace>>;
export interface VariablesOptions extends ListingOptions {readonly full?: boolean}
export type KnowledgeDetail = 'variables' | 'scripts';
const moduleEntry = (context: ModuleContext) => ({name: context.module.name, directory: context.module.directory});
export const variablesView = (paths:PathOperations,root: string, contexts: readonly ModuleContext[], full: boolean) => ({
    root: normalPath(paths,root), modules: contexts.map(context => ({
        ...moduleEntry(context), variables: full ? context.variables : importantVariables(context)
    }))
});
export function scriptsView(paths:PathOperations,root: string, contexts: readonly ModuleContext[]) {
    return mapErrorsOr(flattenArrayOfErrorsOr(contexts.map(context => mapErrorsOr(resolveModuleScripts(paths,context),
        scripts => ({...moduleEntry(context), scripts})))),
        modules => ({root: normalPath(paths,root), modules}));
}
function renderEntries<T extends {name: string; directory: string}>(paths:PathOperations,view: {root: string; modules: readonly T[]},
                                                                    dictionary: (entry: T) => unknown, json: boolean, formats: StructuredFileFormats, error: Output): string {
    if (json) return JSON.stringify(view) + '\n';
    return view.modules.map(entry => entry.name + '  ' + entry.directory + '\n' +
        renderYamlView(paths,dictionary(entry),formats,error).trimEnd().split('\n').map(line => '  ' + line).join('\n') + '\n').join('');
}
export async function inspectModuleKnowledge(paths:PathOperations,context: ExecutionContext, errorOutput: Output, load: LoadWorkspace,
                                             cwd: () => string, detail: KnowledgeDetail, options: VariablesOptions, formats: StructuredFileFormats): Promise<void> {
    const selection = reportOutcome(compileSelection(options), errorOutput);
    const directory = options.directory ?? cwd();
    debugMessage(context, 'files', () => 'Loading project and configuration knowledge from ' + directory);
    const loaded = await withProfiling(context.clock, context.profiling('files'), detail + '.load',
        withMetrics(context.metrics('files'), detail + '.load', isValue, load))(directory);
    const workspace = reportOutcome(loaded, errorOutput);
    const constructed = await withProfiling(context.clock, context.profiling('variables'), 'variables.construct',
        withMetrics(context.metrics('variables'), 'variables.construct', isValue, async () => moduleContexts(paths,selection, workspace)))();
    debugMessage(context, 'variables', () => 'Constructed module contexts: ' +
        (isValue(constructed) ? String(constructed.value.length) : 'failed'));
    const contexts = reportOutcome(constructed, errorOutput);
    if (detail === 'variables') {
        context.output(renderEntries(paths,variablesView(paths,workspace.root, contexts, !!options.full), entry => entry.variables, !!options.json, formats, errorOutput));
        return;
    }
    const resolved = await withProfiling(context.clock, context.profiling('scripts'), 'scripts.resolve',
        withMetrics(context.metrics('scripts'), 'scripts.resolve', isValue, async () => scriptsView(paths,workspace.root, contexts)))();
    context.output(renderEntries(paths,reportOutcome(resolved, errorOutput), entry => entry.scripts, !!options.json, formats, errorOutput));
}

/** Read-only canonical catalogue, independent of module selection. */
export async function inspectTemplates(paths:PathOperations,context:ExecutionContext,errorOutput:Output,load:LoadWorkspace,
                                       cwd:()=>string,options:{directory?:string;json?:boolean},formats:StructuredFileFormats):Promise<void>{
    const workspace=reportOutcome(await load(options.directory??cwd()),errorOutput);
    const projects=workspace.projects.map(project=>({
        name:project.identity.name,
        templates:[...(project.templates?.definitions??new Map())].sort(([a],[b])=>a<b?-1:a>b?1:0).map(([name,definition])=>({
            name,definition,effective:project.templates!.effective.get(name)
        })),
        ...(project.templateOverrides===undefined?{}:{overrides:[...project.templateOverrides].sort(([a],[b])=>a<b?-1:a>b?1:0).map(([folder,catalog])=>({
            folder,templates:[...catalog.definitions].sort(([a],[b])=>a<b?-1:a>b?1:0).map(([name,definition])=>({name,definition,effective:catalog.effective.get(name)}))
        }))})
    }));
    const view={root:normalPath(paths,workspace.root),projects};
    context.output(options.json?JSON.stringify(view)+'\n':renderYamlView(paths,view,formats,errorOutput));
}
