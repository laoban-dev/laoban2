import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
// Ported from COBOL-TS: graphs/graph/src/graph.neighbourhood.spec.ts
import { describe, it, test, mock } from "node:test";
import { expect } from "expect";
const { graphNeighbourhood }=require('../src/index');

test('generic graph neighbourhood preserves source order and includes shared roots once', () => {
    const a = { name: 'a', deps: [] };
    const b = { name: 'b', deps: [a] };
    const c = { name: 'c', deps: [b] };
    const d = { name: 'd', deps: [] };
    const nodes = [c, a, d, b];
    expect(graphNeighbourhood(nodes, [b, b], { dependsOn: n => n.deps })).toEqual({ upstream: [a, b], downstream: [c, b], nodes: [c, a, b] });
    expect(graphNeighbourhood(nodes, [], { dependsOn: n => n.deps })).toEqual({ upstream: [], downstream: [], nodes: [] });
});
