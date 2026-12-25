import type {PathOperations} from '@laoban/config-discovery';
import {errors, value, flatMapErrorsOr, flatMapErrorsOrK, mapErrorsOr, makeErrorFromException} from '@laoban/errors';
import type {ErrorsOr} from '@laoban/errors';
import {findWorkspaceRoot, workspaceMarker, readLocalDocument, isDocumentObject} from '@laoban/config-discovery';
import type {LocalFileAccess, DocumentValue, StructuredFileFormats} from '@laoban/config-discovery';
import {nonBlank} from './dependencies';
import {parseComponentDefinitions} from './components';
import type {ComponentDefinitions} from './components';
import {discoverModules, validateModuleNames} from './discovery';
import type {ModuleSource, ModuleInfo} from './discovery';

export interface ProjectIdentity {readonly name: string; readonly description: string | null; readonly directory: string; readonly version?:string}
export interface ProjectDefinition {readonly identity: ProjectIdentity; readonly references: readonly string[]; readonly template?:string; readonly architecture?:DocumentValue}
export interface ProjectFragment {
    readonly definition: ProjectDefinition;
    readonly componentDefinitions: ComponentDefinitions;
    readonly modules: readonly ModuleInfo[];
}
export function parseProject(paths:Pick<PathOperations,'join'|'basename'>,directory: string, document: DocumentValue): ErrorsOr<ProjectDefinition> {
    const file = workspaceMarker(paths,directory,'laoban.yaml');
    if (!isDocumentObject(document)) return errors(file + ': expected project configuration object');
    const {name, description, projects, template, architecture} = document;
    if (architecture!==undefined && architecture!==false && !isDocumentObject(architecture))
        return errors(file+': $.architecture: expected an object or false');
    if (Object.hasOwn(document, "template") && !nonBlank(template)) return errors(file+": $.template: expected a non-empty template name");
    if (Object.hasOwn(document, 'name') && !nonBlank(name)) return errors(file + ': $.name: expected a non-empty string');
    if (Object.hasOwn(document, 'description') && typeof description !== 'string') return errors(file + ': $.description: expected a string');
    if (Object.hasOwn(document, 'projects') && (!Array.isArray(projects) || !projects.every(nonBlank)))
        return errors(file + ': $.projects: expected an array of non-empty paths');
    return value({identity: {name: typeof name === 'string' ? name : paths.basename(directory) || directory,
        description: typeof description === 'string' ? description : null, directory},
        references: Array.isArray(projects) ? projects.filter(nonBlank) : [], ...(typeof template==="string"?{template}:{}), ...(architecture!==undefined?{architecture}:{})});
}
export async function optionalDocument(files: LocalFileAccess, file: string, warnIfMissing: boolean, formats:StructuredFileFormats): Promise<ErrorsOr<DocumentValue>> {
    try {
        const kind = await files.inspect(file);
        if (kind === undefined) return warnIfMissing ? {value: {}, warnings: ['Missing workspace configuration: ' + file]} : value({});
        if (kind !== 'file') return errors(file + ': expected a regular file');
        return readLocalDocument(files.paths,files.readBytes, file,formats);
    } catch (error) { return makeErrorFromException('Check configuration ' + file, error); }
}
/** Shared acquisition of a project's own components and modules. The caller
 * supplies the already decoded project definition (metadata-only or strict). */
export async function acquireProjectFragment(files: LocalFileAccess, modules: ModuleSource, definition: ProjectDefinition, formats:StructuredFileFormats): Promise<ErrorsOr<ProjectFragment>> {
    const root = definition.identity.directory;
    const declared = definition.references.length
        ? {value: definition, warnings: ['Child projects are declared but recursive project composition is not yet supported; using only ' + root]}
        : value(definition);
    return flatMapErrorsOrK(declared, async definition => {
        const components = flatMapErrorsOr(await optionalDocument(files, workspaceMarker(files.paths,root,'components.yaml'), false,formats),
            doc => parseComponentDefinitions(workspaceMarker(files.paths,root,'components.yaml'), doc));
        return flatMapErrorsOrK(components, async componentDefinitions =>
            mapErrorsOr(flatMapErrorsOr(await discoverModules(files.paths,modules, root), members => validateModuleNames(files.paths,root, members)),
                members => ({definition, componentDefinitions, modules: members})));
    });
}
/** Acquire only the nearest workspace's own modules. Recursive composition is deliberately deferred. */
export async function discoverProject(files: LocalFileAccess, modules: ModuleSource, start: string, formats:StructuredFileFormats): Promise<ErrorsOr<ProjectFragment>> {
    return flatMapErrorsOrK(await findWorkspaceRoot(files, start), async root => {
        const definition = flatMapErrorsOr(await optionalDocument(files, workspaceMarker(files.paths,root,'laoban.yaml'), true,formats),
            doc => parseProject(files.paths,root, doc));
        return flatMapErrorsOrK(definition, def => acquireProjectFragment(files, modules, def,formats));
    });
}
