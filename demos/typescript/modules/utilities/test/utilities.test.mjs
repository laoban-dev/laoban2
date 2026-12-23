import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normaliseName, exclaim } from '../dist/index.js';

test('normalises surrounding whitespace', () => {
    assert.equal(normaliseName('  Laoban  '), 'Laoban');
    assert.equal(normaliseName('  '), '');
});

test('adds an exclamation mark', () => {
    assert.equal(exclaim('Hello'), 'Hello!');
});
