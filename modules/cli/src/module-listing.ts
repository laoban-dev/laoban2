import {componentLanguages, compileSelection, projectView} from 'laoban-module-discovery';
import type {Component, ModuleInfo, ProjectFragment, ProjectView, SelectionOptions} from 'laoban-module-discovery';
import {debugMessage, withMetrics, withProfiling} from 'laoban-observability';
import type {ExecutionContext, Output} from 'laoban-observability';
import {isValue, valueOrThrow} from 'laoban-errors';
import type {ErrorsOr} from 'laoban-errors';

export type ListingDetail = 'modules' | 'components';
export interface ListingOptions extends SelectionOptions {readonly directory?: string; readonly json?: boolean}
export type LoadProject = (directory: string) => Promise<ErrorsOr<ProjectFragment>>;

const slash = (path: string) => path.replace(/\\/g, '/');
const moduleEntry = (module: ModuleInfo) => ({
    name: module.name, language: module.language, component: module.component, description: module.description,
    directory: module.directory, file: module.file
});
function componentEntry(detail: ListingDetail, component: Component) {
    return {name: component.name, description: component.description, languages: componentLanguages(component),
        moduleCount: component.modules.length, ...(detail === 'modules' ? {modules: component.modules.map(moduleEntry)} : {})};
}
export function renderListingJson(detail: ListingDetail, view: ProjectView): string {
    return JSON.stringify({root: slash(view.identity.directory), project: {
        name: view.identity.name, description: view.identity.description, directory: '.', shared: false,
        components: view.components.map(component => componentEntry(detail,component)), projects: []
    }}) + '\n';
}
const singleLine = (text: string | null): string => (text ?? '').trim().replace(/\s+/g, ' ');
export function renderListingTable(detail: ListingDetail, view: ProjectView): string {
    const counts = detail === 'components';
    const count = (text: string) => counts ? [text] : [];
    const rows = [
        ['NAME', 'TYPE', 'LANGUAGE', ...count('MODULES'), 'DIRECTORY', 'DESCRIPTION'],
        [singleLine(view.identity.name), 'Project', '', ...count(''), '.', singleLine(view.identity.description)]
    ];
    for (const component of view.components) {
        rows.push(['  ' + singleLine(component.name ?? '(unassigned)'), 'Component',
            componentLanguages(component).join(', ') || '-', ...count(String(component.modules.length)), '', singleLine(component.description)]);
        if (!counts) for (const module of component.modules)
            rows.push(['    ' + singleLine(module.name), 'Module', module.language ?? '-', module.directory, singleLine(module.description)]);
    }
    const widths = rows[0]!.map((_,index) => rows.reduce((width,row) => Math.max(width,row[index]?.length ?? 0),0));
    return ['Workspace: ' + slash(view.identity.directory),
        ...rows.map(row => row.map((cell,index) => cell.padEnd(widths[index]!)).join('  ').trimEnd())].join('\n') + '\n';
}

/** Expected domain diagnostics stay structured until this presentation boundary. */
function report<T>(result: ErrorsOr<T>, errorOutput: Output): T {
    for (const warning of result.warnings ?? []) errorOutput('Warning: ' + warning + '\n');
    return valueOrThrow(result);
}
export async function listModules(context: ExecutionContext, errorOutput: Output, load: LoadProject, cwd: () => string,
                                  detail: ListingDetail, options: ListingOptions): Promise<void> {
    const selection = report(compileSelection(options), errorOutput);
    const directory = options.directory ?? cwd();
    debugMessage(context, 'files', () => 'Loading workspace from ' + directory);
    const loaded = await withProfiling(context.clock,context.profiling('files'),'modules.load',
        withMetrics(context.metrics('files'),'modules.load',isValue,load))(directory);
    const project = report(loaded,errorOutput);
    const view = await withProfiling(context.clock,context.profiling('modules'),'modules.select',
        withMetrics(context.metrics('modules'),'modules.select',()=>true,async()=>projectView(project,selection)))();
    debugMessage(context,'modules',()=> 'Selected ' + view.components.reduce((n,c)=>n+c.modules.length,0) + '/' + project.modules.length + ' modules');
    context.output(options.json ? renderListingJson(detail,view) : renderListingTable(detail,view));
}
