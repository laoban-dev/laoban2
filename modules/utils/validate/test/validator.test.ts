// Ported from COBOL-TS: modules/utils/functional/validator/src/validator.spec.ts
import { describe, test } from "node:test";
import { expect } from "expect";
import { mustBeArrayOf, mustBeArrayOfIfPresent, mustBeBoolean, mustBeBooleanIfPresent, mustBeNameAnd, mustBeNumber, mustBeNumberIfPresent, mustBeObjectWithFields, mustBeString, mustBeStringIfPresent, mustBeValue } from '../src/validator';
describe('mustBeType (required)', () => {
    test('flags undefined', () => {
        expect(mustBeString('ctx')(undefined as never)).toEqual([
            'ctx is required but was undefined'
        ]);
    });
    test('flags null', () => {
        expect(mustBeString('ctx')(null as never)).toEqual([
            'ctx is required but was null'
        ]);
    });
    test('returns no errors for correct type', () => {
        expect(mustBeNumber('n')(42)).toEqual([]);
    });
    test('returns error for wrong type', () => {
        expect(mustBeBoolean('b')('true' as never)).toEqual([
            'b must be a boolean'
        ]);
    });
});
describe('mustBeTypeIfPresent (optional)', () => {
    test('skips undefined', () => {
        expect(mustBeStringIfPresent('s')(undefined)).toEqual([]);
    });
    test('skips null', () => {
        expect(mustBeNumberIfPresent('n')(null as never)).toEqual([]);
    });
    test('returns no errors for correct type', () => {
        expect(mustBeBooleanIfPresent('b')(false)).toEqual([]);
    });
    test('returns error for wrong type', () => {
        expect(mustBeStringIfPresent('s')(123 as never)).toEqual([
            's must be a string'
        ]);
    });
});
describe('Array validators', () => {
    const numArr = mustBeArrayOf(mustBeNumber);
    const numArrOpt = mustBeArrayOfIfPresent(mustBeNumber);
    test('mustBeArrayOf: valid array', () => {
        expect(numArr('arr')([1, 2, 3])).toEqual([]);
    });
    test('mustBeArrayOf: element error', () => {
        expect(numArr('arr')([1, 'x' as never, 3])).toEqual([
            'arr[1] must be a number'
        ]);
    });
    test('mustBeArrayOf: non-array value', () => {
        expect(numArr('arr')(5 as never)).toEqual([
            'arr must be an array'
        ]);
    });
    test('mustBeArrayOfIfPresent: skips undefined', () => {
        expect(numArrOpt('arr')(undefined)).toEqual([]);
    });
    test('mustBeArrayOfIfPresent: skips null', () => {
        expect(numArrOpt('arr')(null as never)).toEqual([]);
    });
    test('mustBeArrayOfIfPresent: element error', () => {
        expect(numArrOpt('arr')([1, 'x' as never])).toEqual([
            'arr[1] must be a number'
        ]);
    });
    test('mustBeArrayOfIfPresent: non-array value', () => {
        expect(numArrOpt('arr')(5 as never)).toEqual([
            'arr must be an array'
        ]);
    });
});
describe('mustBeObjectWithFields', () => {
    interface Dummy {
        a: string;
        b?: number;
    }
    const validateDummy = mustBeObjectWithFields<Dummy>({
        a: mustBeString,
        b: mustBeNumberIfPresent
    });
    test('valid object', () => {
        expect(validateDummy('d')({ a: 'hi', b: 10 })).toEqual([]);
    });
    test('missing required field returns error', () => {
        expect(validateDummy('d')({ b: 5 } as never)).toEqual([
            'd.a is required but was undefined'
        ]);
    });
    test('invalid optional field', () => {
        expect(validateDummy('d')({ a: 'ok', b: 'no' as never })).toEqual([
            'd.b must be a number'
        ]);
    });
    test('non-object value', () => {
        expect(validateDummy('d')(123 as never)).toEqual([
            'd must be an object'
        ]);
    });
});
describe('mustBeNameAnd', () => {
    const validate = mustBeNameAnd(mustBeString);
    const reqValidate = mustBeNameAnd(mustBeString, true);
    test('valid NameAnd', () => {
        expect(validate('context')({ key1: 'value1', key2: 'value2' })).toEqual([]);
    });
    test('value wrong type', () => {
        expect(validate('context')({ key1: 'value1', key2: 42 as never })).toEqual([
            "context.key2 must be a string"
        ]);
    });
    test('missing value', () => {
        expect(reqValidate('context')(null as never)).toEqual([
            "context must be an object"
        ]);
        expect(validate('context')(null as never)).toEqual([]);
        expect(reqValidate('context')(undefined as never)).toEqual([
            "context must be an object"
        ]);
        expect(validate('context')(undefined as never)).toEqual([]);
    });
    test('non-object value', () => {
        expect(validate('context')('not an object' as never)).toEqual([
            "context must be an object"
        ]);
    });
});
describe("mustBeValue", () => {
    test("returns no errors when value matches", () => {
        const validator = mustBeValue("expected");
        expect(validator("value")("expected")).toEqual([]);
    });
    test("returns an error when value does not match", () => {
        const validator = mustBeValue("expected");
        expect(validator("value")("actual")).toEqual([
            "value must be expected but was actual"
        ]);
    });
    test("uses strict equality", () => {
        const expected = {
            value: 1
        };
        const validator = mustBeValue(expected);
        expect(validator("value")(expected)).toEqual([]);
        expect(validator("value")({
            value: 1
        })).toEqual([
            "value must be [object Object] but was [object Object]"
        ]);
    });
});
describe("mustBeObjectWithFields required handling", () => {
    interface Dummy {
        value: string;
    }
    const optional = mustBeObjectWithFields<Dummy>({
        value: mustBeString
    });
    const required = mustBeObjectWithFields<Dummy>({
        value: mustBeString
    }, true);
    test("allows undefined when object is optional", () => {
        expect(optional("object")(undefined as never)).toEqual([]);
    });
    test("allows null when object is optional", () => {
        expect(optional("object")(null as never)).toEqual([]);
    });
    test("rejects undefined when object is required", () => {
        expect(required("object")(undefined as never)).toEqual([
            "object must be an object"
        ]);
    });
    test("rejects null when object is required", () => {
        expect(required("object")(null as never)).toEqual([
            "object must be an object"
        ]);
    });
});
describe("mustBeNameAnd additional cases", () => {
    const validator = mustBeNameAnd(mustBeString);
    const required = mustBeNameAnd(mustBeString, true);
    test("rejects arrays", () => {
        expect(validator("context")([
            "one",
            "two"
        ] as never)).toEqual([
            "context must be a NameAnd object, not an array"
        ]);
    });
    test("accepts an empty object", () => {
        expect(validator("context")({})).toEqual([]);
    });
    test("accepts an empty required object", () => {
        expect(required("context")({})).toEqual([]);
    });
    test("collects errors from several values", () => {
        expect(validator("context")({
            first: 10 as never,
            second: false as never
        })).toEqual([
            "context.first must be a string",
            "context.second must be a string"
        ]);
    });
});
