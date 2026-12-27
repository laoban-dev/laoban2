// Ported from COBOL-TS: modules/utils/functional/validator/src/validator.spec.ts
import { describe, test } from "node:test";
import { expect } from "expect";
import { combineValidators, composeOr, composeTypedOr, mustBeArrayOf, mustBeObjectWithFields, mustBeString, type Validator } from '../src/validator';
describe('combineValidators', () => {
    const atLeast3: Validator<string> = ctx => v => v.length >= 3 ? [] : [`${ctx} must be at least 3 chars`];
    const combined = combineValidators(mustBeString, atLeast3);
    test('returns no errors for valid string', () => {
        expect(combined('ctx')('abcd')).toEqual([]);
    });
    test('collects errors from both validators when wrong type', () => {
        expect(combined('ctx')(123 as never)).toEqual([
            'ctx must be a string',
            'ctx must be at least 3 chars'
        ]);
    });
    test('returns length-error for short string', () => {
        expect(combined('ctx')('ab')).toEqual(['ctx must be at least 3 chars']);
    });
});
describe('composeOr', () => {
    const either = composeOr({
        string: mustBeString,
        stringArray: mustBeArrayOf(mustBeString)
    });
    test('passes if first validator succeeds', () => {
        expect(either('x')('foo')).toEqual([]);
    });
    test('passes if second validator succeeds', () => {
        expect(either('x')(['bar'])).toEqual([]);
    });
    test('returns reasons if none succeed', () => {
        expect(either('x')(123 as never)).toEqual([
            'x is not a string because x must be a string',
            'x is not a stringArray because x must be an array'
        ]);
    });
});
describe('validation options', () => {
    type TestSource = {
        filename: string;
    };
    const sourceAwareValidator: Validator<string, TestSource> = (ctx, options) => value => {
        if (value === 'bad') {
            return [
                `${ctx} in ${options?.source?.filename} is bad`
            ];
        }
        return [];
    };
    test('passes source to a validator', () => {
        expect(sourceAwareValidator('field', {
            source: {
                filename: 'test.cpy'
            }
        })('bad')).toEqual([
            'field in test.cpy is bad'
        ]);
    });
    test('combineValidators passes options through', () => {
        const combined = combineValidators(mustBeString, sourceAwareValidator);
        expect(combined('field', {
            source: {
                filename: 'test.cpy'
            }
        })('bad')).toEqual([
            'field in test.cpy is bad'
        ]);
    });
    test('mustBeArrayOf passes options to item validators', () => {
        const validator = mustBeArrayOf(sourceAwareValidator);
        expect(validator('values', {
            source: {
                filename: 'test.cpy'
            }
        })(['good', 'bad'])).toEqual([
            'values[1] in test.cpy is bad'
        ]);
    });
    test('mustBeObjectWithFields passes options to field validators', () => {
        interface TestObject {
            value: string;
        }
        const validator = mustBeObjectWithFields<TestObject, TestSource>({
            value: sourceAwareValidator
        });
        expect(validator('object', {
            source: {
                filename: 'test.cpy'
            }
        })({
            value: 'bad'
        })).toEqual([
            'object.value in test.cpy is bad'
        ]);
    });
});
describe("composeTypedOr", () => {
    type Value = {
        type: "string";
        value: string;
    } | {
        type: "number";
        value: number;
    };
    const stringValidator: Validator<Value> = ctx => value => value.type === "string"
        ? []
        : [
            `${ctx} must be a string value`
        ];
    const numberValidator: Validator<Value> = ctx => value => value.type === "number"
        ? []
        : [
            `${ctx} must be a number value`
        ];
    const validators = {
        string: stringValidator,
        number: numberValidator
    };
    test("uses the validator selected by typeFn", () => {
        const validator = composeTypedOr(value => value.type, validators);
        expect(validator("value")({
            type: "string",
            value: "hello"
        })).toEqual([]);
        expect(validator("value")({
            type: "number",
            value: 42
        })).toEqual([]);
    });
    test("returns an error when typeFn returns no type", () => {
        const validator = composeTypedOr(() => undefined as never, validators);
        expect(validator("value")({
            type: "string",
            value: "hello"
        })).toEqual([
            "value has no valid type"
        ]);
    });
    test("returns an error for an illegal type", () => {
        const validator = composeTypedOr(() => "illegal" as never, validators);
        expect(validator("value")({
            type: "string",
            value: "hello"
        })).toEqual([
            "value has illegal type illegal. Legal values are: number, string"
        ]);
    });
});
