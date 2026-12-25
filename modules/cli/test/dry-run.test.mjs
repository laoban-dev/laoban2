import {test} from 'node:test';
import assert from 'node:assert/strict';
import {stat} from 'node:fs/promises';
import {join} from 'node:path';
import {fixture} from '../test-support/script-selection-fixture.mjs';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
const {dryRunLines,commandText}=require('../src/dry-run');

test('dry-run summarises repeated module commands, --full expands them, with no change to JSON or explicit generation view',async t=>{
    const {root,success,inspect,run}=await fixture(t);
    const lines=async(...args)=>(await success(...args)).stdout.trimEnd().split(/\r?\n/);
    const detailed=['modules/alpha> file:mkDir(created)','modules/beta> file:mkDir(created)','modules/gamma> file:mkDir(created)'];
    assert.deepEqual(await lines('mutate','-d'),['3 modules> file:mkDir(created)']);
    assert.deepEqual(await lines('mutate','--dryRun'),['3 modules> file:mkDir(created)']);
    assert.deepEqual(await lines('mutate','-d','--full'),detailed);
    assert.deepEqual(await lines('mutate','--generational-plan'),['Generation 1',...detailed]);
    assert.deepEqual(await inspect('mutate','-d','--full'),await inspect('mutate','-d'));
    assert.deepEqual(await lines('mutate','-d','-m','^beta$'),[detailed[1]]);
    for(const name of ['alpha','beta','gamma'])await assert.rejects(stat(join(root,'modules',name,'created')),{code:'ENOENT'});
    await assert.rejects(stat(join(root,'.laoban','sessions')),{code:'ENOENT'});
    const invalid=await run('mutate','--full');assert.notEqual(invalid.status,0);assert.match(invalid.stderr,/--full requires --dry-run/);
    assert.deepEqual(await lines('mutate','-d','-m','^(alpha|beta)$'),['2 modules> file:mkDir(created)']);
    assert.deepEqual(await lines('run','file:pwd','-d'),['3 modules> file:pwd']);
});

test('dry-run keeps the same command in separate dependency generations',async t=>{
    const {success}=await fixture(t);
    assert.equal((await success('reduction','-d')).stdout,'3 modules> file:pwd\n'.repeat(3));
    const full=(await success('reduction','-d','--full')).stdout;
    assert.equal(full,'modules/alpha> file:pwd\nmodules/beta> file:pwd\nmodules/gamma> file:pwd\n'.repeat(3));
});

test('dry-run groups only adjacent identical commands of one occurrence and execution group',()=>{
    const candidate=(module,overrides={})=>({
        rootScript:'check',path:[{step:2,script:'test'}],step:1,group:1,singleton:false,
        target:{scope:'module',module},action:{kind:'ready',executor:'file',command:'rmFile(cache)',directory:module},...overrides
    });
    const show=n=>n.action.directory+'> '+commandText(n.action);
    const a=candidate('a'),b=candidate('b'),c=candidate('c'),d=candidate('d');
    const workspace=candidate(null,{target:{scope:'workspace',module:null},action:{...a.action,directory:'.'}});
    const otherExecutor=candidate('x',{action:{...a.action,directory:'x',executor:'shell'}});
    const otherGroup=candidate('e',{group:2});
    const otherOccurrence=candidate('f',{step:2});
    const singleton=candidate('s',{singleton:true});
    const changed=candidate('g',{action:{...a.action,directory:'g',command:'rmFile(other)'}});
    const batch=[a,b,workspace,c,d,otherExecutor,otherGroup,otherOccurrence,singleton,changed];
    const original=JSON.stringify(batch);
    assert.deepEqual(dryRunLines(batch,show),[
        '2 modules> file:rmFile(cache)','.> file:rmFile(cache)','2 modules> file:rmFile(cache)',
        'x> rmFile(cache)','e> file:rmFile(cache)','f> file:rmFile(cache)','s> file:rmFile(cache)','g> file:rmFile(other)'
    ]);
    assert.equal(JSON.stringify(batch),original);
    assert.deepEqual(dryRunLines([a,a],show),[show(a),show(a)]);
    assert.deepEqual(dryRunLines([],show),[]);
});
