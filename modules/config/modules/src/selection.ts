import {errors, value, flattenArrayOfErrorsOr, mapErrorsOr} from '@laoban/errors';
import type {ErrorsOr} from '@laoban/errors';
import type {ModuleInfo} from './discovery';
import type {ProjectIdentity, ProjectFragment} from './project';
import {groupComponents} from './components';
import type {Component} from './components';

export interface SelectionOptions {readonly module?: string; readonly component?: string; readonly project?: string; readonly folder?: string; readonly role?:string}
export type ModuleSelection = Readonly<Record<Exclude<keyof SelectionOptions,'role'>, RegExp | undefined>> & {readonly role?:RegExp};
const selectors = ['module','component','project','folder','role'] as const;
export function compileSelection(options: SelectionOptions): ErrorsOr<ModuleSelection> {
    const compiled = selectors.map(key => {
        try { return value(options[key] === undefined ? undefined : new RegExp(options[key])); }
        catch (error) { return errors('--' + key + ': invalid regex: ' + (error instanceof Error ? error.message : String(error))); }
    });
    return mapErrorsOr(flattenArrayOfErrorsOr(compiled), patterns => ({
        module: patterns[0], component: patterns[1], project: patterns[2], folder: patterns[3], ...(patterns[4]===undefined?{}:{role:patterns[4]})
    }));
}
const matches = (pattern: RegExp | undefined, actual: string | null): boolean =>
    pattern === undefined || (actual !== null && pattern.test(actual));
export function matchesSelectionFields(selection: ModuleSelection,module:string|null,component:string|null,project:string|null,folder:string):boolean {
    return matches(selection.module,module) && matches(selection.component,component) &&
        matches(selection.project,project) && matches(selection.folder,folder);
}
export function matchesOwnedModule(selection: ModuleSelection, identity: ProjectIdentity, module: ModuleInfo): boolean {
    return matchesSelectionFields(selection,module.name,module.component,identity.name,module.directory) && matches(selection.role,module.role);
}
export interface ProjectView {readonly identity: ProjectIdentity; readonly components: readonly Component[]}
export function projectView(project: ProjectFragment, selection: ModuleSelection): ProjectView {
    const identity = project.definition.identity;
    return {identity, components: groupComponents(project.componentDefinitions,
        project.modules.filter(module => matchesOwnedModule(selection, identity, module)))};
}
