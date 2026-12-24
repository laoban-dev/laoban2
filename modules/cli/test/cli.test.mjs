import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import {join, basename} from 'node:path';
import {sourcePreload} from '../test-support/cli-fixture.mjs';

test("source CLI starts", () => {
  const cli = fileURLToPath(new URL("../src/index.ts", import.meta.url));
  assert.match(execFileSync(process.execPath, [...sourcePreload,cli], {encoding: "utf8"}), /Usage: laoban/);
});

test('global help and nested command help describe observations; bad syntax exits nonzero', () => {
    const cli=fileURLToPath(new URL('../src/index.ts',import.meta.url));
    const run=(...args)=>spawnSync(process.execPath,[...sourcePreload,cli,...args],{encoding:'utf8'});
    for(const args of [['--help'],['zip','--help'],['admin','systems','--help']]){
        const result=run(...args);assert.equal(result.status,0);assert.match(result.stdout,/--metrics/);assert.match(result.stdout,/--profile/);assert.match(result.stdout,/--focus/);assert.equal(result.stderr,'');
    }
    for(const args of [['unknown'],['zip','--directory'],['zip','extra'],['zip','--typo'],['zip','--focus'],['zip','--focus','laoban:unknown']]){
        const result=run(...args);assert.notEqual(result.status,0,args.join(' '));assert.ok(result.stderr);
    }
    const systems=run('admin','systems');
    assert.equal(systems.status,0,systems.stderr);
    assert.equal(systems.stderr,'');
    assert.deepEqual(systems.stdout.trim().split(/\r?\n/).map(line=>line.split(':')[0]),
        ['clean','config','files','module-graph','modules','scripts','update','variables','zip']);
});
