import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
import {describe, it} from 'node:test';
import assert from 'node:assert/strict';
const {
    value, errors, mapErrorsOr, flatMapErrorsOr, mapErrorsOrK,
    flatMapErrorsOrK, flattenArrayOfErrorsOr, partitionNameAndErrorsOr,
    isErrors, isValue, valueOrThrow, makeErrorFromException, ErrorsException
}=require('../src/index');


const ok = {value: 4, warnings: ['first']};
const warned = (value, warnings) => ({value, warnings});
const err = {errors: ['bad'], warnings: ['second'], reference: 'ref', extras: {context: true}};
const plus = n => ({value: n + 2, warnings: ['plus']});
const double = n => ({value: n * 2, warnings: ['double']});
const fail = () => err;
const identity = x => x;
const samples = [value(4), ok, errors('bad'), err];
const asyncFn = f => async x => f(x);

describe('ErrorsOr warnings', () => {
    it('constructs warnings without changing success/failure or empty shapes', () => {
        assert.deepEqual([4, 5].map(value), [{value: 4}, {value: 5}]);
        assert.equal(isValue(ok), true);
        assert.equal(isErrors(err), true);
        assert.deepEqual(errors('bad'), {errors: ['bad']});
    });
    it('maps values and preserves warnings; errors remain unchanged', () => {
        assert.deepEqual(mapErrorsOr(ok, n => n + 1), {value: 5, warnings: ['first']});
        assert.equal(mapErrorsOr(err, () => assert.fail('must not run')), err);
    });
    it('flat maps in encounter order, including duplicates and downstream failure metadata', () => {
        const repeated = flatMapErrorsOr(ok, n => ({value: n, warnings: ['first']}));
        assert.deepEqual(repeated, {value: 4, warnings: ['first', 'first']});
        assert.deepEqual(flatMapErrorsOr(ok, fail), {...err, warnings: ['first', 'second']});
        assert.equal(flatMapErrorsOr(err, () => assert.fail('must not run')), err);
        assert.deepEqual(ok.warnings, ['first']);
        assert.deepEqual(err.warnings, ['second']);
    });
    it('accumulates independent warnings on both success and failure', () => {
        assert.deepEqual(flattenArrayOfErrorsOr([ok, warned(5, ['next'])]),
            {value: [4, 5], warnings: ['first', 'next']});
        assert.deepEqual(flattenArrayOfErrorsOr([ok, err, warned(5, ['next']), errors('other')]),
            {errors: ['bad', 'other'], warnings: ['first', 'second', 'next']});
        assert.deepEqual(flattenArrayOfErrorsOr([value(1), value(2)]), {value: [1, 2]});
        assert.deepEqual(flattenArrayOfErrorsOr([]), {value: []});
        assert.deepEqual(partitionNameAndErrorsOr({a: ok, b: err, c: warned(5, ['next'])}),
            {values: {a: 4, c: 5}, errors: ['bad'], warnings: ['first', 'second', 'next']});
        assert.deepEqual(partitionNameAndErrorsOr({a: value(1)}), {values: {a: 1}, errors: []});
    });
    it('retains warnings across explicit exception conversion', () => {
        assert.throws(() => valueOrThrow(err), e => {
            assert.ok(e instanceof ErrorsException);
            assert.deepEqual(e.warnings, err.warnings);
            assert.equal(e.reference, err.reference);
            assert.deepEqual(makeErrorFromException('boundary', e).warnings, err.warnings);
            return true;
        });
    });
    it('async variants agree with sync, including failure and short-circuiting', async () => {
        for (const sample of samples) {
            assert.deepEqual(await mapErrorsOrK(sample, async n => n + 1), mapErrorsOr(sample, n => n + 1));
            for (const f of [plus, double, fail, value]) {
                assert.deepEqual(await flatMapErrorsOrK(sample, asyncFn(f)), flatMapErrorsOr(sample, f));
            }
        }
        assert.equal(await flatMapErrorsOrK(err, async () => assert.fail('must not run')), err);
    });
    it('obeys functor identity and composition across all outcome shapes', async () => {
        const f = n => n + 3;
        const g = n => n * 2;
        for (const sample of samples) {
            assert.deepEqual(mapErrorsOr(sample, identity), sample);
            assert.deepEqual(mapErrorsOr(mapErrorsOr(sample, f), g), mapErrorsOr(sample, n => g(f(n))));
            assert.deepEqual(await mapErrorsOrK(sample, asyncFn(identity)), sample);
            assert.deepEqual(await mapErrorsOrK(await mapErrorsOrK(sample, asyncFn(f)), asyncFn(g)),
                await mapErrorsOrK(sample, async n => g(f(n))));
        }
    });
    it('obeys monad left and right identity and associativity, including async', async () => {
        for (const f of [plus, double, fail, value]) {
            assert.deepEqual(flatMapErrorsOr(value(4), f), f(4));
            assert.deepEqual(await flatMapErrorsOrK(value(4), asyncFn(f)), f(4));
            for (const sample of samples) {
                assert.deepEqual(flatMapErrorsOr(sample, value), sample);
                assert.deepEqual(await flatMapErrorsOrK(sample, asyncFn(value)), sample);
                for (const g of [plus, double, fail, value]) {
                    assert.deepEqual(flatMapErrorsOr(flatMapErrorsOr(sample, f), g),
                        flatMapErrorsOr(sample, n => flatMapErrorsOr(f(n), g)));
                    assert.deepEqual(await flatMapErrorsOrK(await flatMapErrorsOrK(sample, asyncFn(f)), asyncFn(g)),
                        await flatMapErrorsOrK(sample, n => flatMapErrorsOrK(f(n), asyncFn(g))));
                }
            }
        }
    });
});
