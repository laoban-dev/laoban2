import {flatMapErrorsOrK,isErrors,makeErrorFromException} from '@laoban/errors';
import type {ErrorsOr} from '@laoban/errors';
import {canonicaliseConfiguration, discoverConfiguration, orderedContributions, findWorkspaceRoot, workspaceMarker} from '@laoban/config-discovery';
import type {LocalFileAccess,StructuredFileFormats} from '@laoban/config-discovery';
import {loadTemplateCatalog,loadFolderTemplateCatalog} from '@laoban/template-config';
import {standardExecutorSyntax} from '@laoban/script-config';
import type {ExecutorSyntax} from '@laoban/script-config';
import {defaultFunctions} from '@laoban/template';
import type {TemplateFunction} from '@laoban/template';
import {parseProject, acquireProjectFragment} from './project';
import type {TemplateCatalog} from '@laoban/template-config';
import type {ModuleSource} from './discovery';
import {prepareWorkspace} from './knowledge';
import type {LoadedWorkspace} from './knowledge';
import {readVersionSnapshot} from './version-file';
export * from './version-file';

/** Strict acquisition for interpretation. The root is decoded once: its authored
 * value supplies project identity; the same acquired graph supplies canonical
 * contributions. No module guard or script resolution occurs at this boundary. */
export async function loadWorkspace(files: LocalFileAccess, modules: ModuleSource, start: string, formats:StructuredFileFormats,
                                    syntax: ExecutorSyntax = standardExecutorSyntax,
                                    functions: ReadonlyMap<string, TemplateFunction> = defaultFunctions): Promise<ErrorsOr<LoadedWorkspace>> {
    return flatMapErrorsOrK(await findWorkspaceRoot(files, start), async root =>
        flatMapErrorsOrK(await discoverConfiguration(files, workspaceMarker(files.paths,root,'laoban.yaml'),formats), async graph =>
            flatMapErrorsOrK(canonicaliseConfiguration(graph, syntax, functions), async canonical =>
                flatMapErrorsOrK(parseProject(files.paths,root, graph.fragments.get(graph.root)!.value), async definition =>
                    flatMapErrorsOrK(await acquireProjectFragment(files, modules, definition,formats), async project =>
                        flatMapErrorsOrK(await loadTemplateCatalog(files, orderedContributions(canonical),formats), async templates => {
                            const overrides=new Map<string,TemplateCatalog>();
                            for(const module of project.modules){
                                const folder=module.authored.templates;
                                if(typeof folder!=='string'||overrides.has(folder))continue;
                                const result=await loadFolderTemplateCatalog(files,root,folder,formats);
                                if(isErrors(result))return result;
                                overrides.set(folder,result.value);
                            }
                            // Presence opts into the quality step. Read/validate policy data only in
                            // that step, so an unrelated script does not evaluate metrics.
                            let metricsFilePresent:boolean;
                            try{metricsFilePresent=await (files.inspectEntry??files.inspect)(workspaceMarker(files.paths,root,'metrics.yaml'))!==undefined;}
                            catch(e){return makeErrorFromException('Inspect metrics.yaml',e);}
                            const snapshot=await readVersionSnapshot(files,root,formats);
                            return flatMapErrorsOrK(snapshot,async snapshot=>prepareWorkspace(files.paths,{...project,definition:{...definition,identity:{...definition.identity,...(snapshot?{version:snapshot.state.version}:{})}}}, canonical, syntax, templates,overrides,snapshot,metricsFilePresent));
                        }))))));
}
