import {errors, value, flattenArrayOfErrorsOr, mapErrorsOr} from 'laoban-errors';
import type {ErrorsOr} from 'laoban-errors';
import type {ModuleInfo} from './discovery.js';
import type {ProjectIdentity, ProjectFragment} from './project.js';
import {groupComponents} from './components.js';
import type {Component} from './components.js';

export interface SelectionOptions {readonly module?: string; readonly component?: string; readonly project?: string; readonly folder?: string}
export type ModuleSelection = Readonly<Record<keyof SelectionOptions, RegExp | undefined>>;
const selectors = ['module','component','project','folder'] as const;
export function compileSelection(options: SelectionOptions): ErrorsOr<ModuleSelection> {
    const compiled = selectors.map(key => {
        try { return value(options[key] === undefined ? undefined : new RegExp(options[key])); }
        catch (error) { return errors('--' + key + ': invalid regex: ' + (error instanceof Error ? error.message : String(error))); }
    });
    return mapErrorsOr(flattenArrayOfErrorsOr(compiled), patterns => ({
        module: patterns[0], component: patterns[1], project: patterns[2], folder: patterns[3]
    }));
}
const matches = (pattern: RegExp | undefined, actual: string | null): boolean =>
    pattern === undefined || (actual !== null && pattern.test(actual));
export function matchesOwnedModule(selection: ModuleSelection, identity: ProjectIdentity, module: ModuleInfo): boolean {
    return matches(selection.module, module.name) && matches(selection.component,module.component) &&
        matches(selection.project,identity.name) && matches(selection.folder,module.directory);
}
export interface ProjectView {readonly identity: ProjectIdentity; readonly components: readonly Component[]}
export function projectView(project: ProjectFragment, selection: ModuleSelection): ProjectView {
    const identity = project.definition.identity;
    return {identity, components: groupComponents(project.componentDefinitions,
        project.modules.filter(module => matchesOwnedModule(selection, identity, module)))};
}
