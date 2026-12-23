import { test } from 'node:test';
import assert from 'node:assert/strict';
import { greet } from '../dist/index.js';

test('greets by name', () => {
    assert.equal(greet('Laoban'), 'Hello, Laoban!');
});

test('greets using both shared libraries', () => {
    assert.equal(greet('  Laoban  '), 'Hello, Laoban!');
    assert.equal(greet('  '), 'Hello, world!');
});
