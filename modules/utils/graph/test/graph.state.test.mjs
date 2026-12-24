import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
// Ported from COBOL-TS: graphs/graph/src/graph.state.spec.ts
import { describe, it, test, mock } from "node:test";
import { expect } from "expect";
const { makeNodeExecutionState }=require('../src/graph.state');

it('preserves inactive outcomes and resets the execution list', () => {
    const first = makeNodeExecutionState(['a', 'b']);
    first.record('a', true);
    first.record('b', true);
    const next = makeNodeExecutionState(['a', 'b'], first.state);
    expect(next.state.executed).toEqual([]);
    next.record('b', 'failed');
    expect(next.state).toEqual({ outcomes: Object.assign(Object.create(null), { a: true, b: 'failed' }), executed: ['b'] });
    expect(first.state.outcomes.b).toBe(true);
});
it('records outcomes in stable graph order regardless of completion order', () => {
    const update = makeNodeExecutionState(['a', 'b', 'c']);
    update.record('c', true);
    update.record('a', false);
    update.record('c', false);
    expect(update.state.executed).toEqual(['a', 'c']);
    expect(update.state.outcomes.c).toBe(false);
    expect(() => makeNodeExecutionState(['a', 'a'])).toThrow('Duplicate graph node name');
});
