import type {PathOperations} from '@laoban/config-discovery';
import {flattenArrayOfErrorsOr, mapErrorsOr, flatMapErrorsOr, errors, value, isErrors} from '@laoban/errors';
import type {ErrorsOr} from '@laoban/errors';
import {includedContributions, orderedContributions, selectOrderedContributions, resolveSelectedScripts, isDocumentObject} from '@laoban/config-discovery';
import type {CanonicalConfiguration, CanonicalContribution, ContributionSelection, DocumentObject, DocumentValue, OrderedContribution} from '@laoban/config-discovery';
import type {TemplateCatalog} from '@laoban/template-config';
import {standardExecutorSyntax, releaseTag} from '@laoban/script-config';
import type {ExecutorSyntax, Scripts} from '@laoban/script-config';
import {groupComponents, componentLanguages} from './components';
import type {Component, ComponentDefinitions} from './components';
import {validateModuleNames,parseModule} from './discovery';
import type {ModuleInfo} from './discovery';
import type {ProjectFragment, ProjectIdentity} from './project';
import {matchesOwnedModule} from './selection';
import type {ModuleSelection} from './selection';
import type {VersionSnapshot} from './version-file';

/** Right-biased union, atomic at each key. Explicit null/false/objects replace,
 * unlike a recursive merge or a truthiness-based default. Identity is {}. */
export const mergeVariables = (older: DocumentObject, newer: DocumentObject): DocumentObject => ({...older, ...newer});

export interface ProjectContext {
    readonly key: string;
    readonly rootTemplate?:string;
    readonly architecture?:DocumentValue;
    readonly qualityMetrics?:true;
    readonly versionSnapshot?:VersionSnapshot;
    readonly templates?: TemplateCatalog;
    readonly templateOverrides?: ReadonlyMap<string,TemplateCatalog>;
    readonly identity: ProjectIdentity;
    readonly contributions: readonly OrderedContribution[];
    readonly modules: readonly ModuleInfo[];
    readonly componentDefinitions: ComponentDefinitions;
    readonly components: readonly Component[];
    readonly executorSyntax: ExecutorSyntax;
}
const prepared = Symbol('prepared workspace');
/** Prepared once, before module selection. Currently a single owning project.
 * Future composed projects can extend this projection without changing module contexts. */
export interface LoadedWorkspace {
    readonly [prepared]: true;
    readonly root: string;
    readonly projects: readonly [ProjectContext];
}
export function prepareWorkspace(paths:Pick<PathOperations,'join'>,project: ProjectFragment, canonical: CanonicalConfiguration,
                                 executorSyntax: ExecutorSyntax = standardExecutorSyntax, templates?: TemplateCatalog, overrides:ReadonlyMap<string,TemplateCatalog>=new Map(), versionSnapshot?:VersionSnapshot, metricsFilePresent=false): ErrorsOr<LoadedWorkspace> {
    const identity = project.definition.identity;
    return flatMapErrorsOr(validateModuleNames(paths,identity.directory, project.modules), authored =>
        mapErrorsOr(flattenArrayOfErrorsOr(authored.map(module => resolveModuleTemplate(module, typeof module.authored.templates==='string'?overrides.get(module.authored.templates):templates))), modules => ({
        [prepared]: true, root: identity.directory, projects: [{
            key: identity.directory, identity, ...(project.definition.architecture!==undefined?{architecture:project.definition.architecture}:{}),
            ...(metricsFilePresent||project.definition.architecture?{qualityMetrics:true as const}:{}), ...(versionSnapshot?{versionSnapshot}:{}), ...(project.definition.template?{rootTemplate:project.definition.template}:{}), contributions: orderedContributions(canonical),
            modules, componentDefinitions: project.componentDefinitions,
            components: groupComponents(project.componentDefinitions, modules), executorSyntax,
            ...(templates===undefined?{}:{templates}),
            ...(overrides.size?{templateOverrides:overrides}:{})
        }]
    })));
}

/** Effective language must be known before component grouping and guard evaluation. */
export function resolveModuleTemplate(module:ModuleInfo, catalog:TemplateCatalog|undefined):ErrorsOr<ModuleInfo>{
    const name=module.authored.template;
    if(typeof name!=='string')return value(module);
    if(catalog===undefined)return typeof module.authored.templates==='string'?errors(module.file+': missing template override catalogue'):value(module);
    const effectiveTemplate=catalog.effective.get(name);
    if(!effectiveTemplate)return errors(module.file+': unknown template '+name);
    if(module.language!==null && effectiveTemplate.language!==undefined && module.language!==effectiveTemplate.language)
        return errors(module.file+': authored language conflicts with template '+name+' language '+effectiveTemplate.language);
    const language=effectiveTemplate.language??module.language;
    if(language===null)return errors(module.file+': no effective language for template '+name);
    return value({...module,language,effectiveTemplate});
}

export interface ModuleContext {
    readonly module: ModuleInfo;
    readonly project: ProjectIdentity;
    readonly variables: DocumentObject;
    readonly contributions: ContributionSelection;
    readonly properties: DocumentObject;
    readonly executorSyntax: ExecutorSyntax;
}
const reserved = ['architecture', 'qualityMetrics', 'language', 'module', 'component', 'project', 'moduleName', 'laobanDirectory', 'moduleDirectory', 'moduleOffset', 'projectOffset', 'version', 'releaseTag'];
const omit = (fields: DocumentObject, keys: readonly string[]): DocumentObject =>
    Object.fromEntries(Object.entries(fields).filter(([key]) => !keys.includes(key)));
const pick = (fields: DocumentObject, keys: readonly string[]): DocumentObject =>
    Object.fromEntries(keys.filter(key => Object.hasOwn(fields, key)).map(key => [key, fields[key]!]));
const withoutReserved = (fields: DocumentObject) => omit(fields, reserved);
const ordinaryFields = (contribution: CanonicalContribution): DocumentObject =>
    mergeVariables(omit(contribution.otherFields, ['name', 'description', 'projects', 'properties', 'templates']), contribution.properties);
const mergeFields = (field: (contribution: CanonicalContribution) => DocumentObject,
                     contributions: readonly CanonicalContribution[]): DocumentObject =>
    contributions.reduce((merged, c) => mergeVariables(merged, field(c)), {});
/** Calculated definitions compose by name independently of ordinary
 * right-biased, atomic object-valued properties. Later definitions win. */
const mergeOrdinaryFields=(contributions:readonly CanonicalContribution[]):DocumentObject=>
    contributions.reduce((merged,c)=>{
        const fields=ordinaryFields(c);
        const previous=isDocumentObject(merged.variables)?merged.variables:{};
        const next=isDocumentObject(fields.variables)?fields.variables:undefined;
        return {...mergeVariables(merged,fields),...(next===undefined?{}:{variables:mergeVariables(previous,next)})};
    },{} as DocumentObject);
export const normalPath = (paths:Pick<PathOperations,'normalize'|'sep'>,path: string): string => paths.normalize(path).split(paths.sep).join('/');
export const moduleDirectoryAbsolute = (paths:Pick<PathOperations,'join'|'normalize'|'sep'>,identity: ProjectIdentity, module: ModuleInfo): string =>
    normalPath(paths,paths.join(identity.directory, ...module.directory.split('/')));
const projectFields = (identity: ProjectIdentity): DocumentObject => ({
    name: identity.name, ...(identity.description === null ? {} : {description: identity.description})
});

const versionFields=(identity:ProjectIdentity):DocumentObject=>identity.version===undefined?{}:{version:identity.version,releaseTag:releaseTag(identity.version)};

function derivedFields(paths:PathOperations,project: ProjectContext, component: Component, module: ModuleInfo): DocumentObject {
    const authored = component.name === null ? {} : project.componentDefinitions.get(component.name)?.authored ?? {};
    const componentFields = mergeVariables(omit(authored, ['name']), {
        languages: componentLanguages(component), ...(component.name === null ? {} : {name: component.name})
    });
    return {
        ...versionFields(project.identity),
        ...(project.architecture===undefined?{}:{architecture:project.architecture}),
        ...(project.qualityMetrics?{qualityMetrics:true}:{}),
        module: module.authored, component: componentFields, project: projectFields(project.identity),
        moduleName: module.name, laobanDirectory: normalPath(paths,project.identity.directory),
        moduleDirectory: moduleDirectoryAbsolute(paths,project.identity, module), moduleOffset: module.directory,
        projectOffset: normalPath(paths,paths.relative(moduleDirectoryAbsolute(paths,project.identity,module),project.identity.directory)),
        ...(module.language === null ? {} : {language: module.language})
    };
}

/** Every guard sees the same seed: unguarded contributions plus actual module,
 * component and project identity. Guarded properties cannot bootstrap other
 * guards, and configuration can never supply a reserved derived field. */
function buildContext(paths:PathOperations,project: ProjectContext, component: Component, module: ModuleInfo): ErrorsOr<ModuleContext> {
    const derived = derivedFields(paths,project, component, module);
    const dictionary = (fields: DocumentObject) => mergeVariables(withoutReserved(fields), derived);
    const unguarded = project.contributions.filter(([, c]) => c.inheritedBy === undefined).map(([, c]) => c);
    const seed = dictionary(mergeOrdinaryFields(unguarded));
    const selected = selectOrderedContributions(seed, project.contributions);
    if (isErrors(selected)) return {...selected, errors: selected.errors.map(error =>
        moduleDirectoryAbsolute(paths,project.identity, module) + ': ' + error)};
    return mapErrorsOr(selected, contributions => {
        const included = includedContributions(contributions).map(([, c]) => c);
        return {module, project: project.identity, contributions, executorSyntax: project.executorSyntax,
            properties: mergeFields(c => c.properties, included),
            variables: dictionary(mergeOrdinaryFields(included))};
    });
}

export type ModulePredicate = (project: ProjectIdentity, module: ModuleInfo) => boolean;
export function projectModuleContextsMatching(paths:PathOperations,matches: ModulePredicate, project: ProjectContext): ErrorsOr<ModuleContext[]> {
    return flattenArrayOfErrorsOr(project.components.flatMap(component =>
        component.modules.filter(module => matches(project.identity, module)).map(module => buildContext(paths,project, component, module))));
}
export const projectModuleContexts = (paths:PathOperations,selection: ModuleSelection, project: ProjectContext): ErrorsOr<ModuleContext[]> =>
    projectModuleContextsMatching(paths,(identity, module) => matchesOwnedModule(selection, identity, module), project);
export function moduleContextsMatching(paths:PathOperations,matches: ModulePredicate, workspace: LoadedWorkspace): ErrorsOr<ModuleContext[]> {
    return mapErrorsOr(flattenArrayOfErrorsOr(workspace.projects.map(project => projectModuleContextsMatching(paths,matches, project))),
        contexts => contexts.flat());
}
export const moduleContexts = (paths:PathOperations,selection: ModuleSelection, workspace: LoadedWorkspace): ErrorsOr<ModuleContext[]> =>
    moduleContextsMatching(paths,(identity, module) => matchesOwnedModule(selection, identity, module), workspace);

/** Find the innermost containing module without evaluating any module guards.
 * Native path-relative comparison avoids string-prefix false positives. */
export function currentModuleDirectory(paths:PathOperations,directory: string, workspace: LoadedWorkspace): string | undefined {
    const candidates = workspace.projects.flatMap(project =>
        project.modules.map(module => moduleDirectoryAbsolute(paths,project.identity, module))).filter(parent => {
        const path = paths.relative(parent, directory);
        return !paths.isAbsolute(path) && path !== '..' && !path.startsWith('..' + paths.sep);
    });
    return candidates.sort((a,b) => b.length - a.length)[0];
}

/** Default inspection is a projection of the existing dictionary, never another
 * guard evaluation. Keep declared properties and arbitrary authored module flags. */
export function importantVariables(context: ModuleContext): DocumentObject {
    const fields = pick(context.variables, ['language', 'module', 'component', 'moduleName',
        'laobanDirectory', 'moduleDirectory', 'moduleOffset', 'projectOffset', 'version', 'releaseTag']);
    const project = (key: string, value: DocumentValue): DocumentValue => {
        // These two fields are constructed as objects in derivedFields.
        if (key === 'module' && typeof value === 'object' && value !== null && !Array.isArray(value))
            return omit(value, ['language', 'component', 'template', 'templates', 'links', 'devLinks', 'peerLinks']);
        if (key === 'component' && typeof value === 'object' && value !== null && !Array.isArray(value))
            return pick(value, ['name', 'description', 'languages']);
        return value;
    };
    return mergeVariables(withoutReserved(pick(context.variables, Object.keys(context.properties))),
        Object.fromEntries(Object.entries(fields).map(([key, value]) => [key, project(key, value)])));
}

/** Workspace-scope actions use the selected configuration and project identity,
 * never the module which happened to supply that selection. */
export function contextProgramVariables(paths:PathOperations,context: ModuleContext): DocumentObject {
    const included = includedContributions(context.contributions).map(([, c]) => c);
    return mergeVariables(withoutReserved(mergeOrdinaryFields(included)), {
        ...versionFields(context.project),
        ...(context.variables.architecture===undefined?{}:{architecture:context.variables.architecture}),
        ...(context.variables.qualityMetrics===true?{qualityMetrics:true}:{}),
        project: projectFields(context.project), laobanDirectory: normalPath(paths,context.project.directory)
    });
}
export function resolveModuleScripts(paths:PathOperations,context: ModuleContext): ErrorsOr<Scripts> {
    const result = resolveSelectedScripts(context.executorSyntax, context.contributions);
    return isErrors(result) ? {...result, errors: result.errors.map(problem =>
        moduleDirectoryAbsolute(paths,context.project, context.module) + ': ' + problem)} : result;
}

/** A root generation context is not a discovered module and never enters a graph. */
export function rootTemplateContext(paths:PathOperations,project:ProjectContext):ErrorsOr<ModuleContext|undefined>{
    if(!project.rootTemplate)return value(undefined);
    if(project.modules.some(m=>m.directory==='.'))return errors('Root template conflicts with a module at the project root');
    if(!project.templates?.effective.has(project.rootTemplate))return errors('Unknown root template: '+project.rootTemplate);
    return flatMapErrorsOr(parseModule('module.laoban.yaml',{name:project.identity.name,
        ...(project.identity.description===null?{}:{description:project.identity.description}),template:project.rootTemplate}),module=>
        flatMapErrorsOr(resolveModuleTemplate(module,project.templates),resolved=>
            buildContext(paths,project,{name:null,description:null,modules:[]},resolved)));
}
