import type { GraphTC } from '@laoban/graph';
import type { ErrorsOr } from '@laoban/errors';
import { topologicalSort } from '../src/topological.sort';
// Ported from COBOL-TS: graphs/topological-sort/src/example.spec.ts
import { describe, it, test, mock } from "node:test";
import { expect } from "expect";

function normalise<T>(result: ErrorsOr<T[][]>) {
    return 'errors' in result
        ? result
        : { value: result.value.map(generation => new Set(generation)) };
}
interface TestNode { name: string; dependencies: TestNode[] }
describe('example', () => {
    it('sorts a credit decision into dependency generations', () => {
        const graph: GraphTC<TestNode> = {
            displayString: n => n.name,
            children: n => n.dependencies
        };
        const customerData = {
            name: 'Customer Data',
            dependencies: []
        };
        const accountData = {
            name: 'Account Data',
            dependencies: []
        };
        const creditScore = {
            name: 'Credit Score',
            dependencies: [customerData, accountData]
        };
        const affordability = {
            name: 'Affordability',
            dependencies: [accountData]
        };
        const decision = {
            name: 'Decision',
            dependencies: [creditScore, affordability]
        };
        expect(normalise(topologicalSort(graph, [decision]))).toEqual({
            value: [
                new Set([customerData, accountData]),
                new Set([creditScore, affordability]),
                new Set([decision])
            ]
        });
    });
});
