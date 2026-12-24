// Behavioural ports from Haskell CliSpec (testScriptCommands/testPlanViews).
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm,stat} from 'node:fs/promises';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {fixture} from '../test-support/script-selection-fixture.mjs';

test('Git make/build selection shares the inspected and executable plan; ordinary scripts retain selection',async t=>{
    const {root,success,inspect}=await fixture(t);
    const git=(...args)=>{
        const r=spawnSync('git',['-C',root,...args],{encoding:'utf8'});
        assert.equal(r.status,0,r.stderr);
    };
    git('init','-q');git('config','user.name','Fixture');git('config','user.email','fixture@example.invalid');git('config','commit.gpgsign','false');
    await writeFile(join(root,'.gitignore'),'.laoban/sessions/\n.log\n');
    git('add','.');git('commit','-qm','initial');
    await writeFile(join(root,'modules','beta','changed.txt'),'changed');
    git('add','.');git('commit','-qm','beta changed');
    const make=await inspect('impact','--plan','normalised');
    assert.deepEqual(make.impact,{changed:['beta'],affected:['beta'],reason:'last-commit'});
    assert.deepEqual(make.nodes.map(n=>n.target.module),['beta']);
    assert.equal(make.skipped.find(n=>n.target.module==='gamma').action.reason,'unaffected');
    assert.equal(make.skipped.find(n=>n.target.module==='alpha').action.reason,'unaffected');
    assert.equal(make.edges.length,0);
    assert.deepEqual((await inspect('impact','--build','--plan','normalised')).nodes.map(n=>n.target.module).sort(),['alpha','beta','gamma']);
    assert.equal((await inspect('impact','-m','^gamma$','--plan','normalised')).nodes.length,0);
    assert.equal((await inspect('pwd','--plan','normalised')).nodes.length,3);
    const lines=(await success('impact')).stdout.trim().split(/\r?\n/).map(s=>s.replaceAll('\\','/').split('/').at(-1));
    assert.deepEqual(lines,['beta']);
    await writeFile(join(root,'modules','gamma','dirty.txt'),'untracked');
    const dirty=await inspect('impact','--plan','normalised');
    assert.deepEqual(dirty.impact.affected,['gamma']);
    assert.deepEqual(dirty.nodes.map(n=>n.target.module),['gamma']);
    await writeFile(join(root,'.laoban','shared.txt'),'shared');
    const full=await inspect('impact','--plan','normalised');
    assert.deepEqual(full.impact.changed,['gamma']);
    assert.equal(full.impact.fullValidation,true);
    assert.equal(full.impact.affected.length,3);
    const debug=(await success('impact','--dry-run','--debug','--focus','scripts')).stdout;
    assert.match(debug,/Impact: Full validation .*3 workspace modules required; 1 directly changed/);
    const build=await inspect('impact','--build','--plan','normalised');
    assert.equal(build.impact.changed,null);
    assert.equal(build.impact.fullValidation,true);
});
