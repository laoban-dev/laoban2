import {errors, value, flatMapErrorsOr, mapErrorsOr, flattenArrayOfErrorsOr} from '@laoban/errors';
import type {ErrorsOr} from '@laoban/errors';
import {isDocumentObject} from '@laoban/config-discovery';
import type {DocumentValue} from '@laoban/config-discovery';
import {dependencyOrder, traverseFragments} from '@laoban/graph';
import type {DiscoveredGraph} from '@laoban/graph';
import {nonBlank} from './dependencies';
import type {ComponentDefinitions} from './components';

export interface DebtType {
    readonly description: string;
    readonly inScope: boolean;
    readonly reason?: string;
}
export type DebtTypes = ReadonlyMap<string, DebtType>;
type DebtTypeContribution = Partial<DebtType>;
type DebtTypeContributions = ReadonlyMap<string, DebtTypeContribution>;

function parseDebtTypeFragment(file: string, doc: DocumentValue): ErrorsOr<DebtTypeContributions> {
    if (!isDocumentObject(doc)) return errors(file + ': expected debt types object');
    return mapErrorsOr(flattenArrayOfErrorsOr(Object.entries(doc).filter(([name]) => name !== 'parents')
        .map(([name, fields]): ErrorsOr<readonly [string, DebtTypeContribution]> => {
            const path = file + ': ' + name;
            if (!nonBlank(name) || !isDocumentObject(fields)) return errors(path + ': expected named debt type object');
            const {description, inScope, reason} = fields;
            const unknown = Object.keys(fields).filter(k => !['description', 'inScope', 'reason'].includes(k));
            if (unknown.length) return errors(path + ': unknown fields: ' + unknown.join(', '));
            if (description !== undefined && !nonBlank(description)) return errors(path + '.description: expected non-empty string');
            if (inScope !== undefined && typeof inScope !== 'boolean') return errors(path + '.inScope: expected boolean');
            if (reason !== undefined && !nonBlank(reason)) return errors(path + '.reason: expected non-empty string');
            return value([name, {...(description === undefined ? {} : {description}),
                ...(inScope === undefined ? {} : {inScope}), ...(reason === undefined ? {} : {reason})}]);
        })), entries => new Map(entries));
}

/** The existing configuration graph supplies parent order, canonical identity and
 * diamond/cycle semantics. A type's explicitly authored fields override earlier
 * fields; a local scope-only override need not repeat its shared description. */
export function resolveDebtTypes(graph: DiscoveredGraph<DocumentValue>): ErrorsOr<DebtTypes> {
    return flatMapErrorsOr(dependencyOrder(graph), order =>
        flatMapErrorsOr(traverseFragments(graph, parseDebtTypeFragment), fragments => {
            const merged = new Map<string, DebtTypeContribution>();
            for (const source of order)
                for (const [name, fields] of fragments.fragments.get(source)!.value)
                    merged.set(name, {...merged.get(name), ...fields});
            return mapErrorsOr(flattenArrayOfErrorsOr([...merged].map(([name, fields]): ErrorsOr<readonly [string, DebtType]> =>
                fields.description === undefined
                    ? errors(graph.root + ': ' + name + '.description: required in effective debt type')
                    : value([name, {description: fields.description, inScope: fields.inScope ?? true,
                        ...(fields.reason === undefined ? {} : {reason: fields.reason})}]))), entries => new Map(entries));
        }));
}

export interface DebtFinding {
    readonly component: string;
    readonly id: string;
    readonly type: string;
    readonly description: string;
    readonly impact?: string;
    readonly evidence?: string;
    readonly resolution?: string;
    readonly affectedModules?: readonly string[];
}
export interface DebtKnowledge {
    readonly components: readonly string[];
    readonly types: DebtTypes;
    readonly findings: readonly DebtFinding[];
}

function parseFinding(file: string, component: string, id: string, fields: DocumentValue, types: DebtTypes): ErrorsOr<DebtFinding> {
    const path = file + ': ' + component + '.' + id;
    if (!nonBlank(id) || !isDocumentObject(fields)) return errors(path + ': expected named debt finding object');
    const {type, description, impact, evidence, resolution, affectedModules} = fields;
    const unknown = Object.keys(fields).filter(k => !['type', 'description', 'impact', 'evidence', 'resolution', 'affectedModules'].includes(k));
    if (unknown.length) return errors(path + ': unknown fields: ' + unknown.join(', '));
    if (!nonBlank(type) || !types.has(type)) return errors(path + '.type: unknown debt type ' + String(type));
    if (!nonBlank(description)) return errors(path + '.description: expected non-empty string');
    if (impact !== undefined && !nonBlank(impact)) return errors(path + '.impact: expected non-empty string');
    if (evidence !== undefined && !nonBlank(evidence)) return errors(path + '.evidence: expected non-empty string');
    if (resolution !== undefined && !nonBlank(resolution)) return errors(path + '.resolution: expected non-empty string');
    if (affectedModules !== undefined && (!Array.isArray(affectedModules) || !affectedModules.every(nonBlank)))
        return errors(path + '.affectedModules: expected list of non-empty strings');
    return value({component, id, type, description, ...(impact === undefined ? {} : {impact}),
        ...(evidence === undefined ? {} : {evidence}), ...(resolution === undefined ? {} : {resolution}),
        ...(affectedModules === undefined ? {} : {affectedModules})});
}

export function parseDebt(file: string, doc: DocumentValue, components: ComponentDefinitions, types: DebtTypes): ErrorsOr<DebtKnowledge> {
    if (!isDocumentObject(doc)) return errors(file + ': expected component-keyed debt object');
    return mapErrorsOr(flattenArrayOfErrorsOr(Object.entries(doc).map(([component, entries]): ErrorsOr<DebtFinding[]> => {
        if (!components.has(component)) return errors(file + ': unknown component ' + component + ' (declare it in components.yaml)');
        if (!isDocumentObject(entries)) return errors(file + ': ' + component + ': expected debt findings object');
        return flattenArrayOfErrorsOr(Object.entries(entries).map(([id, fields]) => parseFinding(file, component, id, fields, types)));
    })), groups => ({components: [...components.keys()].sort(), types,
        findings: groups.flat().sort((a, b) => compare(a.component, b.component) || compare(a.id, b.id))}));
}

const compare = (a: string, b: string): number => a < b ? -1 : a > b ? 1 : 0;
export interface DebtSelection {
    readonly component?: string;
    readonly type?: string;
    readonly includeOutOfScope?: boolean;
}
export interface DebtView {
    readonly components: readonly string[];
    readonly types: readonly (DebtType & {readonly name: string})[];
    readonly findings: readonly DebtFinding[];
    readonly excludedOutOfScope: number;
}
export function selectDebt(knowledge: DebtKnowledge, options: DebtSelection): ErrorsOr<DebtView> {
    if (options.component !== undefined && !knowledge.components.includes(options.component))
        return errors('Unknown component: ' + options.component);
    if (options.type !== undefined && !knowledge.types.has(options.type))
        return errors('Unknown debt type: ' + options.type);
    const matches = knowledge.findings.filter(f => (options.component === undefined || f.component === options.component) &&
        (options.type === undefined || f.type === options.type));
    const findings = matches.filter(f => options.includeOutOfScope || knowledge.types.get(f.type)!.inScope);
    return value({
        components: knowledge.components.filter(c => options.component === undefined || c === options.component),
        types: [...knowledge.types].filter(([name, type]) => (options.type === undefined || name === options.type) &&
            (options.includeOutOfScope || type.inScope)).sort(([a], [b]) => compare(a, b)).map(([name, type]) => ({name, ...type})),
        findings, excludedOutOfScope: matches.length - findings.length
    });
}
