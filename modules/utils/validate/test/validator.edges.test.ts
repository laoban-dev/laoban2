// Ported from COBOL-TS: modules/utils/functional/validator/src/validator.edges.spec.ts
import { describe, test } from "node:test";
import { expect } from "expect";
import assert from "node:assert/strict";
import {mustBeNameAnd, mustBeString, mustBeArrayOfIfPresent, composeOr, composeTypedOr, type Validator} from '../src/validator';

test('invalid dictionary keys and values retain their order and context', () => {
    expect(mustBeNameAnd(mustBeString, true)('metadata')({'': 'blank', ' ': 'space', good: 1 as unknown as string})).toEqual([
        'metadata has invalid key: ', 'metadata has invalid key:  ', 'metadata.good must be a string'
    ]);
});
test('optional arrays distinguish absence from malformed and invalid items', () => {
    const validate = mustBeArrayOfIfPresent(mustBeString)('sources');
    expect(validate(undefined)).toEqual([]);
    expect(validate('not an array' as unknown as string[])).toEqual(['sources must be an array']);
    expect(validate([1, 'good', false] as unknown as string[])).toEqual(['sources[0] must be a string', 'sources[2] must be a string']);
});
test('union validation short-circuits successful alternatives and preserves failed reasons', () => {
    const called: string[] = [];
    const one: Validator<number> = ctx => value => {called.push('one'); return value === 1 ? [] : [`${ctx} must be one`];};
    const two: Validator<number> = ctx => value => {called.push('two'); return value === 2 ? [] : [`${ctx} must be two`];};
    const validate = composeOr({one, two})('value');
    expect(validate(1)).toEqual([]);
    expect(called).toEqual(['one']);
    called.length = 0;
    expect(validate(3)).toEqual(['value is not a one because value must be one', 'value is not a two because value must be two']);
    expect(called).toEqual(['one', 'two']);
});
test('typed unions identify absent or illegal discriminators with sorted legal types', () => {
    type Item = {type: string};
    const accepted: Validator<Item> = () => () => [];
    const validate = composeTypedOr((item: Item) => item.type as 'z' | 'a', {z: accepted, a: accepted})('node');
    expect(validate({type: ''})).toEqual(['node has no valid type']);
    expect(validate({type: 'other'})).toEqual(['node has illegal type other. Legal values are: a, z']);
    expect(validate({type: 'a'})).toEqual([]);
});

test('debug output is opt-in and injected through the caller', () => {
    const events: unknown[][] = [];
    const debugLog = (...args: unknown[]) => {events.push(args);};
    const plain = mustBeString('name', {debugLog});
    assert.deepEqual(plain('Ada'), []);
    assert.deepEqual(events, []);
    const debug = mustBeString('name', {debug: true, debugLog});
    assert.deepEqual(debug('Ada'), []);
    assert.deepEqual(events, [['name', 'must be type string', 'Ada']]);
    assert.deepEqual(mustBeString('name', {debug: true})('Ada'), []);
});

test('typed unions reject inherited discriminator keys', () => {
    const validate = composeTypedOr(
        (item: {type: string}) => item.type as 'a',
        {a: (() => () => []) as Validator<{type: string}>}
    )('node');
    assert.deepEqual(validate({type: 'toString'}), [
        'node has illegal type toString. Legal values are: a'
    ]);
});
