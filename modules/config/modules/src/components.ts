import {errors, value, mapErrorsOr, flattenArrayOfErrorsOr} from 'laoban-errors';
import type {ErrorsOr} from 'laoban-errors';
import {isDocumentObject} from 'laoban-config-discovery';
import type {DocumentObject, DocumentValue} from 'laoban-config-discovery';
import {compareText, compareModules} from './discovery.js';
import type {ModuleInfo} from './discovery.js';

export interface ComponentDefinition {readonly description: string | null; readonly authored: DocumentObject}
export type ComponentDefinitions = ReadonlyMap<string, ComponentDefinition>;
export interface Component {
    readonly name: string | null;
    readonly description: string | null;
    readonly modules: readonly ModuleInfo[];
}
export function parseComponentDefinitions(file: string, document: DocumentValue): ErrorsOr<ComponentDefinitions> {
    if (!isDocumentObject(document)) return errors(file + ': expected component definitions object');
    const entries = Object.entries(document).map(([name, fields]): ErrorsOr<[string, ComponentDefinition]> => {
        if (!name.trim()) return errors(file + ': expected a non-empty component name');
        if (!isDocumentObject(fields)) return errors(file + ': ' + name + ': expected component definition object');
        if (Object.hasOwn(fields, 'description') && typeof fields.description !== 'string')
            return errors(file + ': ' + name + '.description: expected a string');
        return value([name, {description: typeof fields.description === 'string' ? fields.description : null, authored: fields}]);
    });
    return mapErrorsOr(flattenArrayOfErrorsOr(entries), all => new Map(all));
}
export function groupComponents(definitions: ComponentDefinitions, modules: readonly ModuleInfo[]): Component[] {
    const groups = new Map<string | null, ModuleInfo[]>();
    for (const module of modules) {
        const group = groups.get(module.component);
        if (group) group.push(module); else groups.set(module.component, [module]);
    }
    return [...groups].sort(([a], [b]) => a === b ? 0 : a === null ? 1 : b === null ? -1 : compareText(a,b))
        .map(([name, members]) => ({name, description: name === null ? null : definitions.get(name)?.description ?? null,
            modules: members.sort(compareModules)}));
}
export const componentLanguages = (component: Component): string[] =>
    [...new Set(component.modules.flatMap(module => module.language === null ? [] : [module.language]))].sort(compareText);
