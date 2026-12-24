import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,rm,access} from 'node:fs/promises';
import {join,dirname} from 'node:path';
import {spawnSync} from 'node:child_process';
import {require, readVersion, state, cli, tsconfig, run, json, fixture} from '../test-support/update-fixture.mjs';

test('prerelease CLI retains all counters, exposes only version, and never writes on dry run or invalid combinations',async t=>{
    const {root,write}=await fixture(t);
    await write('.laoban/version.yaml',state('2.0.0-beta.2',5,2,0));
    await write('.laoban/templates/managed','${version}\n');
    const before=await readFile(join(root,'.laoban/version.yaml'),'utf8');
    const preview=json(run(root,'--alpha','--dry-run','--json'));
    assert.deepEqual(preview.version,{from:'2.0.0-beta.2',to:'2.0.0-alpha.6'});
    assert.equal(await readFile(join(root,'.laoban/version.yaml'),'utf8'),before);
    await assert.rejects(access(join(root,'a/managed.txt')));
    json(run(root,'--alpha','--json'));
    assert.deepEqual(await readVersion(root),state('2.0.0-alpha.6',6,2,0));
    assert.equal(await readFile(join(root,'a/managed.txt'),'utf8'),'2.0.0-alpha.6\n');
    const inspect=spawnSync(process.execPath,['--conditions=development',require.resolve('ts-node/dist/bin.js'),'--transpile-only','--project',tsconfig,cli,'admin','variables','--module','^a$','--full','--json'],{cwd:root,encoding:'utf8',timeout:60000});
    const vars=json(inspect).modules[0].variables;
    assert.equal(vars.version,'2.0.0-alpha.6');assert.equal(vars.project.version,undefined);
    for(const k of ['alpha','beta','rc','versionState','versionSnapshot'])assert.equal(vars[k],undefined);
    json(run(root,'--rc','--json'));
    assert.deepEqual(await readVersion(root),state('2.0.0-rc.1',6,2,1));
    json(run(root,'--set-version','2.0.0-beta.1','--json'));
    assert.deepEqual(await readVersion(root),state('2.0.0-beta.1',6,2,1));
    json(run(root,'--beta','--json'));
    assert.deepEqual(await readVersion(root),state('2.0.0-beta.3',6,3,1));
    for(const flags of [['--alpha','--beta'],['--release','--patch'],['--alpha','--set-version','2.0.0'],['--rc','--module','a']]){
        assert.notEqual(run(root,...flags).status,0);
        assert.deepEqual(await readVersion(root),state('2.0.0-beta.3',6,3,1));
    }
    json(run(root,'--release','--json'));
    assert.deepEqual(await readVersion(root),state('2.0.0',6,3,1));
    json(run(root,'--minor','--alpha','--json'));
    assert.deepEqual(await readVersion(root),state('2.1.0-alpha.1',1,0,0));
    json(run(root,'--patch','--json'));
    assert.deepEqual(await readVersion(root),state('2.1.1'));
    await write('.laoban/version.yaml','version: 2.1.1-alpha.4\nalpha: 0\nbeta: 0\nrc: 0\n');
    assert.notEqual(run(root,'--alpha').status,0);
    assert.equal(await readFile(join(root,'a/managed.txt'),'utf8'),'2.1.1\n');
});
