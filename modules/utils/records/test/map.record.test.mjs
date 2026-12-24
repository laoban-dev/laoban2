import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
// Ported from COBOL-TS: collections/records/src/map.record.spec.ts
import { describe, it, test, mock } from "node:test";
import { expect } from "expect";
const { mapRecord }=require("../src/map.record");

describe('mapRecord', () => {
    test('maps over non-empty record', () => {
        const input = { a: 1, b: 2, c: 3 };
        const result = mapRecord(input, (value) => value * 2);
        expect(result).toEqual({ a: 2, b: 4, c: 6 });
    });
    test('returns empty object for empty record', () => {
        const result = mapRecord({}, (value) => value);
        expect(result).toEqual({});
    });
    test('handles string transformation', () => {
        const input = { a: 10, b: 20 };
        const result = mapRecord(input, (value) => `Value: ${value}`);
        expect(result).toEqual({ a: 'Value: 10', b: 'Value: 20' });
    });
    test('passes correct arguments to mapping function', () => {
        const input = { x: 1, y: 2 };
        const mockFn = mock.fn((value, key, index) => value + index);
        mapRecord(input, mockFn);
        expect(mockFn.mock.callCount()).toBe(2);
        expect(mockFn.mock.calls[0].arguments).toEqual([1, 'x', 0]);
        expect(mockFn.mock.calls[1].arguments).toEqual([2, 'y', 1]);
    });
    test('preserves keys while transforming values', () => {
        const input = { a: 5, b: 10 };
        const result = mapRecord(input, (value) => value.toString());
        expect(result).toEqual({ a: '5', b: '10' });
    });
    test('works with boolean values', () => {
        const input = { a: true, b: false };
        const result = mapRecord(input, (value) => !value);
        expect(result).toEqual({ a: false, b: true });
    });
    test('works with complex objects', () => {
        const input = {
            user1: { name: 'Alice', age: 25 },
            user2: { name: 'Bob', age: 30 }
        };
        const result = mapRecord(input, (value) => ({ ...value, age: value.age + 1 }));
        expect(result).toEqual({
            user1: { name: 'Alice', age: 26 },
            user2: { name: 'Bob', age: 31 }
        });
    });
    test('maps over record with number keys (converted to strings)', () => {
        const input = { 1: 10, 2: 20 };
        const result = mapRecord(input, (value) => value * 2);
        expect(result).toEqual({ 1: 20, 2: 40 });
    });
});
