// Behavioural ports from Haskell CliSpec (testScriptCommands/testPlanViews).
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {join} from 'node:path';
import {fixture} from '../test-support/script-selection-fixture.mjs';

test('Haskell CLI module/component/project/folder intersection, local module, all, errors, ordinary execution',async t=>{
    const {root,run,success,inspect}=await fixture(t);
    const select=['--module','^alpha$','--component','^example$','--project','^script-project$','--folder','^modules/alpha$'];
    assert.deepEqual((await inspect('pwd',...select,'--plan','normalised')).nodes.map(n=>n.target.module),['alpha']);
    assert.equal((await success('pwd',...select)).stdout.trim().replaceAll('\\','/'),join(root,'modules','alpha').replaceAll('\\','/'));
    for(const opts of [['--project','^wrong$'],['-m','^alpha$','-c','^other$'],['--folder','^alpha$'],['-m','['],['-c','['],['--project','['],['--folder','[']]){
        const r=await run('pwd',...opts,'--plan','normalised','--json');assert.notEqual(r.status,0);assert.equal(r.stdout,'');assert.ok(r.stderr);
    }
    const dir=join(root,'modules','beta');
    assert.deepEqual((await inspect('pwd','--directory',dir,'--plan','normalised')).nodes.map(n=>n.target.module),['beta']);
    assert.equal((await inspect('pwd','--directory',dir,'--all','--plan','normalised')).nodes.length,3);
    assert.notEqual((await run('pwd','--directory',dir,'-m','^alpha$')).status,0);
    // Selector must exclude bad active templates from other modules.
    assert.equal((await inspect('invalid','-m','^gamma$','--plan','normalised')).nodes.length,0);
    const invalid=await run('invalid','-m','^beta$','--plan','normalised','--json');assert.notEqual(invalid.status,0);assert.equal(invalid.stdout,'');
});
