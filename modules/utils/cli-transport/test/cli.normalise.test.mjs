import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
import { test } from 'node:test';
import { expect } from 'expect';
const { defaultedValue, normaliseOptions, optionalValue }=require('../src/index');

test('normalisation preserves explicit values and leaves validation to the caller', () => {
    const number = optionalValue(Number);
    expect(number(undefined)).toBeUndefined();
    expect(number('')).toBe(0);
    expect(number('0')).toBe(0);
    expect(number('bad')).toBeNaN();
    const defaultNumber = defaultedValue(Number, 25);
    expect(defaultNumber(undefined)).toBe(25);
    expect(defaultNumber('0')).toBe(0);
    expect(defaultedValue((value) => value, true)(false)).toBe(false);
});
test('typed projections omit absent properties, rename fields and preserve false and empty strings', () => {
    const normalise = normaliseOptions({
        limit: flags => optionalValue(Number)(flags.count),
        file: flags => flags.input,
        raw: flags => flags.raw ?? false
    });
    expect(normalise({})).toStrictEqual({ raw: false });
    const flags = Object.freeze({ count: '0', input: '', raw: false });
    expect(normalise(flags)).toStrictEqual({ limit: 0, file: '', raw: false });
    expect(normalise({ count: 'bad' })).toStrictEqual({ limit: NaN, raw: false });
});
