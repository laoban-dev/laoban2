import {join} from 'node:path';
import {flatMapErrorsOrK,isErrors,errors,value,makeErrorFromException} from '@laoban/errors';
import type {ErrorsOr} from '@laoban/errors';
import {canonicaliseConfiguration, discoverConfiguration, orderedContributions, findWorkspaceRoot, workspaceMarker} from '@laoban/config-discovery';
import type {LocalFileAccess} from '@laoban/config-discovery';
import {loadTemplateCatalog,loadFolderTemplateCatalog} from '@laoban/template-config';
import {standardExecutorSyntax,releaseVersion} from '@laoban/script-config';
import type {ExecutorSyntax} from '@laoban/script-config';
import {defaultFunctions} from '@laoban/template';
import type {TemplateFunction} from '@laoban/template';
import {parseProject, acquireProjectFragment} from './project';
import type {TemplateCatalog} from '@laoban/template-config';
import type {ModuleSource} from './discovery';
import {prepareWorkspace} from './knowledge';
import type {LoadedWorkspace} from './knowledge';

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
                    flatMapErrorsOrK(await acquireProjectFragment(files, modules, definition), async project =>
                        flatMapErrorsOrK(await loadTemplateCatalog(files, orderedContributions(canonical)), async templates => {
                            const overrides=new Map<string,TemplateCatalog>();
                            for(const module of project.modules){
                                const folder=module.authored.templates;
                                if(typeof folder!=='string'||overrides.has(folder))continue;
                                const result=await loadFolderTemplateCatalog(files,root,folder);
                                if(isErrors(result))return result;
                                overrides.set(folder,result.value);
                            }
                            const version=await readProjectVersion(files,root);
                            return flatMapErrorsOrK(version,async version=>prepareWorkspace({...project,definition:{...definition,identity:{...definition.identity,...(version===undefined?{}:{version})}}}, canonical, syntax, templates,overrides));
                        }))))));
}

/** Missing files are allowed for legacy workspaces. Explicitly authored versions are strict. */
export async function readProjectVersion(files:LocalFileAccess,root:string):Promise<ErrorsOr<string|undefined>>{
    const path=join(workspaceMarker(root),'version.txt');
    try{
        const kind=await (files.inspectEntry??files.inspect)(path);
        if(kind===undefined)return value(undefined);
        if(kind!=='file')return errors(path+': expected an ordinary file');
        const parsed=releaseVersion(new TextDecoder().decode(await files.readBytes(path)).trim());
        return isErrors(parsed)?errors(...parsed.errors.map(e=>path+": "+e)):parsed;
    }catch(e){return makeErrorFromException('Read '+path,e);}
}
