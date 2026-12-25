import type {PathOperations} from '@laoban/config-discovery';
import {errors, value, flatMapErrorsOr, flatMapErrorsOrK, flattenArrayOfErrorsOr, mapErrorsOr} from '@laoban/errors';
import type {ErrorsOr} from '@laoban/errors';
import {isDocumentObject} from '@laoban/config-discovery';
import type {DocumentObject, DocumentValue} from '@laoban/config-discovery';
import {nonBlank, parseModuleDependencies} from './dependencies';
import type {EffectiveTemplate} from '@laoban/template-config';
import type {ModuleDependencies, ModuleName} from './dependencies';

export const moduleDetailsName = 'module.laoban.yaml';
export interface ModuleSource {
    readonly findModuleFiles: (root: string) => Promise<ErrorsOr<readonly string[]>>;
    readonly readModuleDocument: (file: string) => Promise<ErrorsOr<DocumentValue>>;
}
export interface ModuleInfo {
    readonly file: string;
    readonly directory: string;
    readonly name: ModuleName;
    readonly language: string | null;
    readonly component: string | null;
    readonly description: string | null;
    readonly dependencies: ModuleDependencies;
    readonly authored: DocumentObject;
    readonly effectiveTemplate?: EffectiveTemplate;
}
export const compareText = (a: string, b: string): number => a < b ? -1 : a > b ? 1 : 0;
export const compareModules = (a: ModuleInfo, b: ModuleInfo): number =>
    compareText(a.name, b.name) || compareText(a.directory, b.directory);

export function parseModule(file: string, document: DocumentValue): ErrorsOr<ModuleInfo> {
    if (!isDocumentObject(document)) return errors(file + ': expected module knowledge object');
    const {name, language, component, description} = document;
    if (!nonBlank(name)) return errors(file + ': $.name: expected a non-empty module name');
    if (Object.hasOwn(document, 'template') && !nonBlank(document.template)) return errors(file + ': $.template: expected a non-empty string');
    if (Object.hasOwn(document, 'templates') && !Array.isArray(document.templates) && !nonBlank(document.templates)) return errors(file + ': $.templates: expected a non-empty folder path');
    if (typeof document.templates==='string' && !nonBlank(document.template)) return errors(file + ': $.templates requires template');
    if (Object.hasOwn(document, 'language') && !nonBlank(language)) return errors(file + ': $.language: expected a non-empty string');
    if (Object.hasOwn(document, 'component') && !nonBlank(component)) return errors(file + ': $.component: expected a non-empty string');
    if (Object.hasOwn(document, 'description') && typeof description !== 'string') return errors(file + ': $.description: expected a string');
    // The walker supplies portable, workspace-relative marker paths, not host paths.
    // Ignore trailing separators and retain the portable dirname root conventions.
    const end=file.replace(/\/+$/,'').lastIndexOf('/');
    const directory=end<0?(file.startsWith('/')?'/':'.'):end===0?'/':end===1&&file.startsWith('/')?'//':file.slice(0,end);
    return mapErrorsOr(parseModuleDependencies(file, document), dependencies => ({
        file, directory, name,
        language: typeof language === 'string' ? language : null,
        component: typeof component === 'string' ? component : null,
        description: typeof description === 'string' ? description : null,
        dependencies, authored: document
    }));
}

/** Stable ordering and independent success/failure accumulation via ErrorsOr. */
export async function discoverModules(paths:Pick<PathOperations,'join'>,source: ModuleSource, root: string): Promise<ErrorsOr<ModuleInfo[]>> {
    return flatMapErrorsOrK(await source.findModuleFiles(root), async files => {
        const results: ErrorsOr<ModuleInfo>[] = [];
        for (const file of [...files].sort(compareText))
            results.push(flatMapErrorsOr(await source.readModuleDocument(paths.join(root, ...file.split('/'))),
                document => parseModule(file, document)));
        return flattenArrayOfErrorsOr(results);
    });
}

/** Shared name diagnostic for listing and dependency graph construction. */
export function duplicateModuleNameErrors(declarations: readonly {name: string; file: string}[]): string[] {
    const names = new Map<string, string[]>();
    for (const declaration of declarations) {
        const files = names.get(declaration.name) ?? [];
        files.push(declaration.file);
        names.set(declaration.name, files);
    }
    return [...names].sort(([a], [b]) => compareText(a, b))
        .filter(([, files]) => files.length > 1)
        .map(([name, files]) => 'Duplicate module name ' + JSON.stringify(name) + ': ' + files.sort(compareText).join(', '));
}

/** Validate names before any display filter. */
export function validateModuleNames(paths:Pick<PathOperations,'join'>,root: string, modules: readonly ModuleInfo[]): ErrorsOr<readonly ModuleInfo[]> {
    const duplicates = duplicateModuleNameErrors(modules.map(module=>({name:module.name,file:paths.join(root,...module.file.split('/'))})));
    return duplicates.length ? errors(...duplicates) : value(modules);
}
