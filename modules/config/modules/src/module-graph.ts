import type {PathOperations} from '@laoban/config-discovery';
import {graphFromDependencies} from '@laoban/graph'
import type {HasDependencies,LabelledGraph} from '@laoban/graph'
import type {ErrorsOr} from '@laoban/errors'
import {dependencyLabels,linkKinds} from './dependencies'
import type {LinkKind,ModuleName} from './dependencies'
import {compareText,duplicateModuleNameErrors} from './discovery'
import type {ModuleInfo} from './discovery'
import type {ProjectFragment,ProjectIdentity} from './project'

/** Ownership is payload rather than part of module identity. The project key
 * need not be the friendly project name. */
export interface OwnedModule<P = string> {
    readonly projectKey: P
    readonly project: ProjectIdentity
    readonly module: ModuleInfo
}
export type ModuleGraph<P = string> = LabelledGraph<ModuleName,OwnedModule<P>,ReadonlySet<LinkKind>>
export const ownedModules = <P>(projectKey:P,project:ProjectIdentity,modules:readonly ModuleInfo[]): OwnedModule<P>[] =>
    modules.map(module=>({projectKey,project,module}))
export const moduleLocation = <P>(paths:Pick<PathOperations,'join'|'normalize'>,owned:OwnedModule<P>): string =>
    paths.normalize(paths.join(owned.project.directory,...owned.module.file.split('/')))
export const moduleDependencyTypeclass = <P>(): HasDependencies<OwnedModule<P>,ModuleName,ReadonlySet<LinkKind>> =>
    ({dependencyKey:owned=>owned.module.name,dependencies:owned=>dependencyLabels(owned.module.dependencies)})

/** Full-domain validation first, then generic graph construction. Cycles are valid. */
export function buildModuleGraph<P>(paths:Pick<PathOperations,'join'|'normalize'>,members:readonly OwnedModule<P>[]): ErrorsOr<ModuleGraph<P>> {
    const names = new Set(members.map(owned=>owned.module.name))
    const problems = duplicateModuleNameErrors(members.map(owned=>({name:owned.module.name,file:moduleLocation(paths,owned)})))
    const ordered = [...members].sort((a,b)=>compareText(a.module.name,b.module.name)||compareText(moduleLocation(paths,a),moduleLocation(paths,b)))
    for (const owned of ordered) for (const [target,kinds] of dependencyLabels(owned.module.dependencies)) {
        if (!names.has(target)) problems.push('Unknown dependency ' + JSON.stringify(target) +
            ' (' + linkKinds.filter(kind=>kinds.has(kind)).join(', ') + ') in module ' +
            JSON.stringify(owned.module.name) + ' at ' + moduleLocation(paths,owned))
    }
    return problems.length ? {errors:problems} : graphFromDependencies(members,moduleDependencyTypeclass<P>())
}
export function workspaceModuleGraph(paths:Pick<PathOperations,'join'|'normalize'>,project:ProjectFragment): ErrorsOr<ModuleGraph> {
    const identity = project.definition.identity
    return buildModuleGraph(paths,ownedModules(identity.directory,identity,project.modules))
}
export function modulesForProject<P>(key:P,graph:ModuleGraph<P>): ReadonlyMap<ModuleName,OwnedModule<P>> {
    return new Map([...graph.nodes].filter(([,owned])=>Object.is(owned.projectKey,key)))
}
