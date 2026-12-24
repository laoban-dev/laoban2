import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
// Ported from COBOL-TS: graphs/planned_graph/src/planned.graph.spec.ts
import { describe, it, test, mock } from "node:test";
import { expect } from "expect";
const { makePlannedGraph }=require('../src/planned.graph');

const graph = {
    name: (node) => node.name,
    displayString: (node) => node.description ?? node.name,
    children: (node) => [...node.dependencies]
};
function node(name, ...dependencies) {
    return { name, dependencies };
}
function mapped(generations) {
    return makePlannedGraph(generations, graph, (original, downstream) => ({
        name: original.name,
        downstream
    }));
}
describe('makePlannedGraph', () => {
    it('maps an empty sorted graph', () => {
        expect(mapped([])).toEqual({ value: [] });
    });
    it('preserves generations and independent nodes', () => {
        const a = node('a');
        const b = node('b');
        expect(mapped([[a, b]])).toEqual({ value: [[
                    { name: 'a', downstream: [] },
                    { name: 'b', downstream: [] }
                ]] });
    });
    it('inverts a linear dependency chain', () => {
        const a = node('a');
        const b = node('b', a);
        const c = node('c', b);
        expect(mapped([[a], [b], [c]])).toEqual({ value: [
                [{ name: 'a', downstream: [1] }],
                [{ name: 'b', downstream: [2] }],
                [{ name: 'c', downstream: [] }]
            ] });
    });
    it('handles fan-out, fan-in and edges that skip generations', () => {
        const root = node('root');
        const independent = node('independent');
        const left = node('left', root);
        const right = node('right', root);
        const combined = node('combined', left, right, root);
        const terminal = node('terminal', combined);
        expect(mapped([[root, independent], [left, right], [combined], [terminal]])).toEqual({ value: [
                [{ name: 'root', downstream: [2, 3, 4] }, { name: 'independent', downstream: [] }],
                [{ name: 'left', downstream: [4] }, { name: 'right', downstream: [4] }],
                [{ name: 'combined', downstream: [5] }],
                [{ name: 'terminal', downstream: [] }]
            ] });
    });
    it('deduplicates repeated dependencies', () => {
        const a = node('a');
        const b = node('b', a, a);
        expect(mapped([[a], [b]])).toEqual({ value: [
                [{ name: 'a', downstream: [1] }],
                [{ name: 'b', downstream: [] }]
            ] });
    });
    it('resolves dependencies using node names, not reference identity', () => {
        const a = node('a');
        const equivalentA = node('a');
        const b = node('b', equivalentA);
        expect(mapped([[a], [b]])).toEqual({ value: [
                [{ name: 'a', downstream: [1] }],
                [{ name: 'b', downstream: [] }]
            ] });
    });
    it('does not modify the input graph', () => {
        const a = node('a');
        const b = node('b', a);
        const generations = [[a], [b]];
        const before = [[{ name: 'a', dependencies: [] }], [{ name: 'b', dependencies: [a] }]];
        expect(mapped(generations)).toEqual({ value: [
                [{ name: 'a', downstream: [1] }],
                [{ name: 'b', downstream: [] }]
            ] });
        expect(generations).toEqual(before);
    });
    it('returns an exact diagnostic for a missing dependency', () => {
        const missing = node('missing');
        const a = node('a', missing);
        expect(mapped([[a]])).toEqual({ errors: ['a: Unknown dependency "missing"'] });
    });
    it('rejects a dependency on another node in the same generation', () => {
        const a = node('a');
        const b = node('b', a);
        expect(mapped([[a, b]])).toEqual({ errors: [
                'b: Dependency "a" must be in an earlier generation'
            ] });
    });
    it('rejects a dependency on a later generation', () => {
        const later = node('later');
        const first = node('first', later);
        expect(mapped([[first], [later]])).toEqual({ errors: [
                'first: Dependency "later" must be in an earlier generation'
            ] });
    });
    it('rejects a self dependency', () => {
        const self = node('self');
        const referring = node('self', self);
        expect(mapped([[referring]])).toEqual({ errors: [
                'self: Dependency "self" must be in an earlier generation'
            ] });
    });
    it('rejects duplicate names across generations', () => {
        expect(mapped([[node('same')], [node('same')]])).toEqual({ errors: [
                'Duplicate graph node "same"'
            ] });
    });
    it('rejects empty names', () => {
        expect(mapped([[node('')]])).toEqual({ errors: [
                'Node 0 ("") has an empty name'
            ] });
    });
    it('uses displayString instead of name for missing dependencies', () => {
        const missing = { name: 'missing', description: 'Missing ledger entry', dependencies: [] };
        const consumer = { name: 'consumer', description: 'Customer total', dependencies: [missing] };
        expect(mapped([[consumer]])).toEqual({ errors: [
                'Customer total: Unknown dependency "Missing ledger entry"'
            ] });
    });
    it('uses displayString instead of name for invalid generation ordering', () => {
        const first = { name: 'first', description: 'First calculation', dependencies: [] };
        const second = { name: 'second', description: 'Second calculation', dependencies: [first] };
        expect(mapped([[first, second]])).toEqual({ errors: [
                'Second calculation: Dependency "First calculation" must be in an earlier generation'
            ] });
    });
    it('uses displayString instead of name when reporting duplicates', () => {
        const first = { name: 'duplicate', description: 'First version', dependencies: [] };
        const second = { name: 'duplicate', description: 'Second version', dependencies: [] };
        expect(mapped([[first], [second]])).toEqual({ errors: [
                'Duplicate graph node "Second version"'
            ] });
    });
    it('uses displayString for unnamed nodes', () => {
        const unnamed = { name: '', description: 'Unlabelled customer operation', dependencies: [] };
        expect(mapped([[unnamed]])).toEqual({ errors: [
                'Node 0 ("Unlabelled customer operation") has an empty name'
            ] });
    });
    it('does not construct H nodes if validation fails', () => {
        const made = [];
        const first = node('first', node('missing'));
        const result = makePlannedGraph([[first]], graph, (n, downstream) => {
            made.push(n.name);
            return { node: n, downstream };
        });
        expect(result).toEqual({ errors: ['first: Unknown dependency "missing"'] });
        expect(made).toEqual([]);
    });
    it('passes a read-only downstream index array to the factory', () => {
        const a = node('a');
        const b = node('b', a);
        const received = [];
        const result = makePlannedGraph([[a], [b]], graph, (n, downstream) => {
            received.push(downstream);
            return n.name;
        });
        expect(result).toEqual({ value: [['a'], ['b']] });
        expect(received.map(indices => [...indices])).toEqual([[1], []]);
        expect(received.map(indices => Object.isFrozen(indices))).toEqual([true, true]);
    });
});
