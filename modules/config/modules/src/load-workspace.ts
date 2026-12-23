import {join} from 'node:path';
import {flatMapErrorsOr, flatMapErrorsOrK} from 'laoban-errors';
import type {ErrorsOr} from 'laoban-errors';
import {canonicaliseConfiguration, discoverConfiguration, findWorkspaceRoot, workspaceMarker} from 'laoban-config-discovery';
import type {LocalFileAccess} from 'laoban-config-discovery';
import {standardExecutorSyntax} from 'laoban-script-config';
import type {ExecutorSyntax} from 'laoban-script-config';
import {defaultFunctions} from 'laoban-template';
import type {TemplateFunction} from 'laoban-template';
import {parseProject, acquireProjectFragment} from './project.js';
import type {ModuleSource} from './discovery.js';
import {prepareWorkspace} from './knowledge.js';
import type {LoadedWorkspace} from './knowledge.js';

/** Strict acquisition for interpretation. The root is decoded once: its authored
 * value supplies project identity; the same acquired graph supplies canonical
 * contributions. No module guard or script resolution occurs at this boundary. */
export async function loadWorkspace(files: LocalFileAccess, modules: ModuleSource, start: string,
                                    syntax: ExecutorSyntax = standardExecutorSyntax,
                                    functions: ReadonlyMap<string, TemplateFunction> = defaultFunctions): Promise<ErrorsOr<LoadedWorkspace>> {
    return flatMapErrorsOrK(await findWorkspaceRoot(files, start), async root =>
        flatMapErrorsOrK(await discoverConfiguration(files, join(workspaceMarker(root), 'laoban.yaml')), async graph =>
            flatMapErrorsOrK(canonicaliseConfiguration(graph, syntax, functions), async canonical =>
                flatMapErrorsOrK(parseProject(root, graph.fragments.get(graph.root)!.value), async definition =>
                    flatMapErrorsOr(await acquireProjectFragment(files, modules, definition),
                        project => prepareWorkspace(project, canonical, syntax))))));
}
