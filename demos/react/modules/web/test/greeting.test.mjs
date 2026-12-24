import {test} from 'node:test';
import assert from 'node:assert/strict';
import {greeting} from '../src/greeting.ts';
test('greets the reader',()=>assert.equal(greeting('Laoban'),'Hello, Laoban!'));
