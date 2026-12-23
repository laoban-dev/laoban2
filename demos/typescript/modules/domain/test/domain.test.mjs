import { test } from 'node:test';
import assert from 'node:assert/strict';
import { greeting } from '../dist/index.js';

test('greets a normalised name', () => {
    assert.equal(greeting('  Laoban  '), 'Hello, Laoban');
});

test('greets the world when no name is supplied', () => {
    assert.equal(greeting('  '), 'Hello, world');
});
