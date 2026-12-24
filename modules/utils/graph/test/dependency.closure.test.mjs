import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
// Ported from COBOL-TS: graphs/graph/src/dependency.closure.spec.ts
import { describe, it, test, mock } from "node:test";
import { expect } from "expect";
const { downstreamDependencyClosure, upstreamDependencyClosure }=require('../src/dependency.closure');

const input = { id: 'input' };
const window = { id: 'window' };
const minimum = { id: 'minimum', dependsOn: ['bogus'], mustBeBefore: ['unrelated'] };
const maximum = { id: 'maximum' };
const output = { id: 'output' };
const unrelated = { id: 'unrelated' };
const nodes = [input, window, minimum, maximum, output, unrelated];
const edges = new Map([
    [input, []], [window, [input]], [minimum, [window]],
    [maximum, [window]], [output, [minimum, maximum]], [unrelated, []]
]);
const tc = { dependsOn: (node) => edges.get(node) ?? [] };
describe('upstreamDependencyClosure', () => {
    it('uses only injected dependsOn and finds transitive dependencies', () => {
        expect(upstreamDependencyClosure([output], tc, () => true)).toEqual([
            output, minimum, window, input, maximum
        ]);
    });
    it('traverses through nonmatching nodes and includes matching roots', () => {
        expect(upstreamDependencyClosure([output], tc, node => node === input)).toEqual([input]);
        expect(upstreamDependencyClosure([minimum], tc, node => node === minimum)).toEqual([minimum]);
        expect(upstreamDependencyClosure([], tc, () => true)).toEqual([]);
    });
});
describe('downstreamDependencyClosure', () => {
    it('finds consumers rather than the dependencies of a selected calculation', () => {
        expect(downstreamDependencyClosure(nodes, [minimum], tc, () => true)).toEqual([minimum, output]);
        expect(downstreamDependencyClosure(nodes, [output], tc, () => true)).toEqual([output]);
    });
    it('finds every transitive consumer of a source, including across branches', () => {
        expect(downstreamDependencyClosure(nodes, [input], tc, () => true)).toEqual([
            input, window, minimum, output, maximum
        ]);
    });
    it('filters the result but still traverses through unmatched intermediates', () => {
        expect(downstreamDependencyClosure(nodes, [input], tc, node => node === output)).toEqual([output]);
    });
    it('uses only injected edges, ignores authored dependsOn and mustBeBefore', () => {
        expect(downstreamDependencyClosure(nodes, [unrelated], tc, () => true)).toEqual([unrelated]);
    });
    it('deduplicates shared descendants, multiple roots and cycles', () => {
        const cyclicTC = { dependsOn: (node) => node === input ? [output] : tc.dependsOn(node) };
        expect(downstreamDependencyClosure(nodes, [minimum, maximum], cyclicTC, () => true)).toEqual([
            minimum, output, input, window, maximum
        ]);
    });
    it('handles empty roots and does not discover nodes omitted from the universe', () => {
        expect(downstreamDependencyClosure(nodes, [], tc, () => true)).toEqual([]);
        expect(downstreamDependencyClosure([input, window], [input], tc, () => true)).toEqual([input, window]);
    });
});
