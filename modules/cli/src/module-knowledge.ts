import {stringify} from 'yaml';
import {compileSelection, importantVariables, moduleContexts, normalPath, resolveModuleScripts} from '@laoban/module-discovery';
import type {LoadedWorkspace, ModuleContext} from '@laoban/module-discovery';
import {isValue, flattenArrayOfErrorsOr, mapErrorsOr} from '@laoban/errors';
import type {ErrorsOr} from '@laoban/errors';
import {debugMessage, withMetrics, withProfiling} from '@laoban/observability';
import type {ExecutionContext, Output} from '@laoban/observability';
import type {ListingOptions} from './module-listing';
import {reportOutcome} from './diagnostics';

export type LoadWorkspace = (directory: string) => Promise<ErrorsOr<LoadedWorkspace>>;
export interface VariablesOptions extends ListingOptions {readonly full?: boolean}
export type KnowledgeDetail = 'variables' | 'scripts';
const moduleEntry = (context: ModuleContext) => ({name: context.module.name, directory: context.module.directory});
export const variablesView = (root: string, contexts: readonly ModuleContext[], full: boolean) => ({
    root: normalPath(root), modules: contexts.map(context => ({
        ...moduleEntry(context), variables: full ? context.variables : importantVariables(context)
    }))
});
export function scriptsView(root: string, contexts: readonly ModuleContext[]) {
    return mapErrorsOr(flattenArrayOfErrorsOr(contexts.map(context => mapErrorsOr(resolveModuleScripts(context),
        scripts => ({...moduleEntry(context), scripts})))),
        modules => ({root: normalPath(root), modules}));
}
function renderEntries<T extends {name: string; directory: string}>(view: {root: string; modules: readonly T[]},
                                                                    dictionary: (entry: T) => unknown, json: boolean): string {
    if (json) return JSON.stringify(view) + '\n';
    return view.modules.map(entry => entry.name + '  ' + entry.directory + '\n' +
        stringify(dictionary(entry)).trimEnd().split('\n').map(line => '  ' + line).join('\n') + '\n').join('');
}
export async function inspectModuleKnowledge(context: ExecutionContext, errorOutput: Output, load: LoadWorkspace,
                                             cwd: () => string, detail: KnowledgeDetail, options: VariablesOptions): Promise<void> {
    const selection = reportOutcome(compileSelection(options), errorOutput);
    const directory = options.directory ?? cwd();
    debugMessage(context, 'files', () => 'Loading project and configuration knowledge from ' + directory);
    const loaded = await withProfiling(context.clock, context.profiling('files'), detail + '.load',
        withMetrics(context.metrics('files'), detail + '.load', isValue, load))(directory);
    const workspace = reportOutcome(loaded, errorOutput);
    const constructed = await withProfiling(context.clock, context.profiling('variables'), 'variables.construct',
        withMetrics(context.metrics('variables'), 'variables.construct', isValue, async () => moduleContexts(selection, workspace)))();
    debugMessage(context, 'variables', () => 'Constructed module contexts: ' +
        (isValue(constructed) ? String(constructed.value.length) : 'failed'));
    const contexts = reportOutcome(constructed, errorOutput);
    if (detail === 'variables') {
        context.output(renderEntries(variablesView(workspace.root, contexts, !!options.full), entry => entry.variables, !!options.json));
        return;
    }
    const resolved = await withProfiling(context.clock, context.profiling('scripts'), 'scripts.resolve',
        withMetrics(context.metrics('scripts'), 'scripts.resolve', isValue, async () => scriptsView(workspace.root, contexts)))();
    context.output(renderEntries(reportOutcome(resolved, errorOutput), entry => entry.scripts, !!options.json));
}
