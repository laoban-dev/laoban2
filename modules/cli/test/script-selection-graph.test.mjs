// Behavioural ports from Haskell CliSpec (testScriptCommands/testPlanViews).
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm,stat} from 'node:fs/promises';
import {join} from 'node:path';
import {step, fixture} from '../test-support/script-selection-fixture.mjs';

test('Haskell CLI guard-contracted linked prerequisite outside all selectors; inspect and execute same DAG',async t=>{
    const {success,inspect}=await fixture(t);
    const select=['--project','^script-project$','-m','^beta$','-c','^other$'];
    const expanded=await inspect('ordered',...select,'--plan','expanded','--no-reduction');
    const normal=await inspect('ordered',...select,'--plan','normalised','--no-reduction');
    const omitted=expanded.nodes.find(n=>n.target.module==='alpha'&&n.step===2);
    const preparation=expanded.nodes.find(n=>n.target.module==='alpha'&&n.step===1);
    const beta=normal.nodes.find(n=>n.target.module==='beta'&&n.step===2);
    assert.equal(expanded.nodes.length,5);assert.equal(normal.nodes.length,4);
    assert.equal(omitted.action.reason,'missing');assert.equal(normal.skipped[0].id,omitted.id);
    assert.ok(expanded.edges.some(e=>e.from===beta.id&&e.to===omitted.id&&e.reasons.includes('links:links')));
    assert.ok(normal.edges.some(e=>e.from===beta.id&&e.to===preparation.id&&e.reasons.includes('via-skipped:'+omitted.id)&&e.reasons.includes('links:links')));
    for(const p of [expanded,normal]){const keys=new Set(p.nodes.map(n=>n.id));assert.ok(p.edges.every(e=>keys.has(e.from)&&keys.has(e.to)));}
    const lines=(await success('ordered',...select)).stdout.trim().split(/\r?\n/).map(s=>s.replaceAll('\\','/').split('/').at(-1)).sort();
    assert.deepEqual(lines,['alpha','beta','beta','beta']);
});

test('Haskell CLI reduction and generation views agree; singleton selection and dry run are side-effect free',async t=>{
    const {root,success,inspect}=await fixture(t);
    for(const stage of [['--plan','expanded'],['--plan','normalised'],['-g']]){
        const reduced=await inspect('reduction','-m','^alpha$',...stage),raw=await inspect('reduction','-m','^alpha$',...stage,'--no-reduction');
        assert.deepEqual(reduced.nodes.map(n=>n.id),raw.nodes.map(n=>n.id));
        assert.equal(reduced.edges.length,2);assert.equal(raw.edges.length,3);
    }
    const p=await inspect('barrier','-m','^alpha$','--plan','normalised');
    assert.equal(p.nodes.length,2);assert.ok(p.nodes.every(n=>n.target.module==='alpha'&&!n.singleton));
    assert.deepEqual([...p.singletons].sort(),p.nodes.map(n=>n.id).sort());assert.equal(p.skipped.length,1);
    assert.deepEqual(await inspect('barrier','-m','^alpha$','-g'),p);
    const allSkipped=await inspect('omitted','--plan','normalised');
    assert.equal(allSkipped.nodes.length,0);assert.equal(allSkipped.skipped.length,3);
    assert.equal((await success('omitted')).stdout,'');
    await success('mutate','--dry-run');for(const name of ['alpha','beta','gamma'])await assert.rejects(stat(join(root,'modules',name,'created')));
});
