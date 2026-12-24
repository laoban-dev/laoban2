import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
// Ported from COBOL-TS: graphs/topological-sort/src/example.spec.ts
import { describe, it, test, mock } from "node:test";
import { expect } from "expect";
const { topologicalSort }=require('../src/topological.sort');

function normalise(result) {
    return 'errors' in result
        ? result
        : { value: result.value.map(generation => new Set(generation)) };
}
describe('example', () => {
    it('sorts a credit decision into dependency generations', () => {
        const graph = {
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
