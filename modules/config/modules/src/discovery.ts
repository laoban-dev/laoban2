import type {PathOperations} from '@laoban/config-discovery';
import {errors, value, flatMapErrorsOr, flatMapErrorsOrK, flattenArrayOfErrorsOr, mapErrorsOr} from '@laoban/errors';
import type {ErrorsOr} from '@laoban/errors';
import {isDocumentObject} from '@laoban/config-discovery';
import type {DocumentObject, DocumentValue} from '@laoban/config-discovery';
import {nonBlank, parseModuleDependencies} from './dependencies';
import type {EffectiveTemplate} from '@laoban/template-config';
import type {ResolvedModuleMetadata} from './module-metadata';
import type {ModuleDependencies, ModuleName} from './dependencies';

export const moduleDetailsName = 'module.laoban.yaml';
export interface ModuleSource {
    readonly findModuleFiles: (root: string) => Promise<ErrorsOr<readonly string[]>>;
    readonly resolveModuleMetadata?: (file:string,authored:DocumentObject)=>Promise<ErrorsOr<ResolvedModuleMetadata>>;
    readonly readModuleDocument: (file: string) => Promise<ErrorsOr<DocumentValue>>;
}
export interface ModuleInfo {
    readonly file: string;
    readonly directory: string;
    readonly name: ModuleName;
    readonly language: string | null;
    readonly component: string | null;
    readonly role: string | null;
    readonly description: string | null;
    readonly dependencies: ModuleDependencies;
    readonly authored: DocumentObject;
    readonly resolved: DocumentObject;
    readonly metadataParents:readonly string[];
    readonly effectiveTemplate?: EffectiveTemplate;
}
export const compareText = (a: string, b: string): number => a < b ? -1 : a > b ? 1 : 0;
export const compareModules = (a: ModuleInfo, b: ModuleInfo): number =>
    compareText(a.name, b.name) || compareText(a.directory, b.directory);


const optionalNonBlank=(document:DocumentObject,key:string):boolean=>!Object.hasOwn(document,key)||nonBlank(document[key]);
function moduleMetadataProblem(document:DocumentObject):string|undefined{
    const invalid=['template','language','component','role'].find(key=>!optionalNonBlank(document,key));
    if(invalid)return '$.'+invalid+': expected a '+(invalid==='role'?'single ':'')+'non-empty string'+
        (invalid==='role'?'; found '+JSON.stringify(document.role)+'. Set role to one permitted name (not an array)':'');
    if(Object.hasOwn(document,'roles'))return '$.roles has been replaced by a single role: <name>';
    if(Object.hasOwn(document,'templates')&&!Array.isArray(document.templates)&&!nonBlank(document.templates))
        return '$.templates: expected a non-empty folder path';
    if(typeof document.templates==='string'&&!nonBlank(document.template))return '$.templates requires template';
    if(Object.hasOwn(document,'description')&&typeof document.description!=='string')return '$.description: expected a string';
    return undefined;
}

export function parseModule(file: string, document: DocumentValue,metadata?:ResolvedModuleMetadata): ErrorsOr<ModuleInfo> {
    if (!isDocumentObject(document)) return errors(file + ': expected module knowledge object');
    const authored=document;
    document=metadata?.fields??document;
    const {name, language, component, role, description} = document;
    if (!nonBlank(authored.name)||!nonBlank(name)) return errors(file + ': $.name: expected a non-empty module name');
    const problem=moduleMetadataProblem(document);
    if(problem)return errors(file + ': ' + name + ': ' + problem);
    // The walker supplies portable, workspace-relative marker paths, not host paths.
    // Ignore trailing separators and retain the portable dirname root conventions.
    const end=file.replace(/\/+$/,'').lastIndexOf('/');
    const directory=end<0?(file.startsWith('/')?'/':'.'):end===0?'/':end===1&&file.startsWith('/')?'//':file.slice(0,end);
    return mapErrorsOr(parseModuleDependencies(file, document), dependencies => ({
        file, directory, name,
        language: typeof language === 'string' ? language : null,
        component: typeof component === 'string' ? component : null,
        role: typeof role === 'string' ? role : null,
        description: typeof description === 'string' ? description : null,
        dependencies, authored, resolved:document, metadataParents:metadata?.parents??[]
    }));
}


async function acquireModule(paths:Pick<PathOperations,'join'>,source:ModuleSource,root:string,file:string):Promise<ErrorsOr<ModuleInfo>>{
    const absolute=paths.join(root,...file.split('/'));
    return flatMapErrorsOrK(await source.readModuleDocument(absolute),async document=>{
        if(!isDocumentObject(document)||!Object.hasOwn(document,'parents'))return parseModule(file,document);
        if(!source.resolveModuleMetadata)return errors(file+': module parent resolution is unavailable');
        return flatMapErrorsOr(await source.resolveModuleMetadata(absolute,document),metadata=>parseModule(file,document,metadata));
    });
}

/** Stable ordering and independent success/failure accumulation via ErrorsOr. */
export async function discoverModules(paths:Pick<PathOperations,'join'>,source: ModuleSource, root: string): Promise<ErrorsOr<ModuleInfo[]>> {
    return flatMapErrorsOrK(await source.findModuleFiles(root), async files => {
        const results: ErrorsOr<ModuleInfo>[] = [];
        for (const file of [...files].sort(compareText))
            results.push(await acquireModule(paths,source,root,file));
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
