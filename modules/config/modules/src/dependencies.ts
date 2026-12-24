import {errors, value, flattenArrayOfErrorsOr, mapErrorsOr} from '@laoban/errors';
import type {ErrorsOr} from '@laoban/errors';
import type {DocumentObject} from '@laoban/config-discovery';

export const linkKinds = ['links', 'devLinks', 'peerLinks'] as const;
export type LinkKind = typeof linkKinds[number];
export type ModuleName = string;
export type ModuleDependencies = Readonly<Record<LinkKind, ReadonlySet<ModuleName>>>;
export const nonBlank = (input: unknown): input is string => typeof input === 'string' && input.trim().length > 0;

export function parseModuleDependencies(file: string, fields: DocumentObject): ErrorsOr<ModuleDependencies> {
    return mapErrorsOr(flattenArrayOfErrorsOr(linkKinds.map(kind => {
        if (!Object.hasOwn(fields, kind)) return value(new Set<ModuleName>());
        const names = fields[kind];
        return Array.isArray(names) && names.every(nonBlank)
            ? value(new Set(names))
            : errors(file + ': $.' + kind + ': expected an array of non-empty module names');
    })), sets => ({links: sets[0]!, devLinks: sets[1]!, peerLinks: sets[2]!}));
}
export function dependencyLabels(dependencies: ModuleDependencies): ReadonlyMap<ModuleName, ReadonlySet<LinkKind>> {
    const labels = new Map<ModuleName, Set<LinkKind>>();
    for (const kind of linkKinds) for (const target of dependencies[kind]) {
        const existing = labels.get(target);
        if (existing) existing.add(kind); else labels.set(target, new Set([kind]));
    }
    return new Map([...labels].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0));
}
