import {test} from 'node:test';
import assert from 'node:assert/strict';
import {errors, flattenArrayOfErrorsOr, value} from '@laoban/errors';
import {combineValidators, mustBeString, validateFlatMap, validateFlatMapLazy} from '../src';
import type {Validator} from '../src';

test('validation composes with existing ErrorsOr accumulation', () => {
    const nonEmpty: Validator<string> = ctx => text => text.trim() ? [] : [ctx + ' is empty'];
    const check = validateFlatMap<string, string>('name', combineValidators(mustBeString, nonEmpty));
    const result = flattenArrayOfErrorsOr([
        check('Ada', name => ({value: name, warnings: ['first warning']})),
        check('', value),
        check('Grace', () => ({...errors('other failure'), warnings: ['last warning']}))
    ]);
    assert.deepEqual(result, {errors: ['name is empty', 'other failure'], warnings: ['first warning', 'last warning']});
});

test('dependent eager and lazy checks retain returned structured warnings', () => {
    const warned = {value: 1, warnings: ['review']};
    assert.deepEqual(validateFlatMap<number, number>('n')(1, () => warned), warned);
    assert.deepEqual(validateFlatMapLazy<number, number>('n')(() => 1, () => warned), warned);
});
