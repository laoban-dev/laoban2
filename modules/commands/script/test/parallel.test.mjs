import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm,stat,readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {fixture} from '../test-support/parallel-fixture.mjs';

test('real CLI reads local worker count and CLI override; dependent process completes before unrelated slow process',async t=>{
    const {root,config,run}=await fixture(t);
    for(const [count,args] of [[2,[]],[1,['-w','2']]]){
        await writeFile(config,'localWorkers: '+count+'\n');
        for(const name of ['a','b','c'])await rm(join(root,name+'.done'),{force:true});
        const r=await run('check','--verbose',...args);assert.equal(r.status,0,r.stderr);assert.deepEqual(r.stdout.trim().split(/\r?\n/).sort(),['a','b','c']);
        for(const name of ['a','b','c'])assert.equal(await readFile(join(root,name+'.done'),'utf8'),'done');
    }
});

test('worker validation precedes execution and previews; CLI override cannot conceal invalid config',async t=>{
    const {root,config,run}=await fixture(t);
    await writeFile(config,'local:\n  workers: 0\n');
    for(const args of [['mutate'],['mutate','--workers','2'],['mutate','--workers','0','--dry-run'],['mutate','-w','1.5']]){
        const r=await run(...args);assert.notEqual(r.status,0,args.join(' '));assert.match(r.stderr,/workers/i);
        for(const n of ['a','b','c'])await assert.rejects(stat(join(root,'modules',n,'created')));
    }
    for(const args of [['mutate','--dry-run'],['mutate','--plan','normalised','--json']]){
        const result=await run(...args);assert.notEqual(result.status,0);assert.match(result.stderr,/workers/i);
    }
    await rm(config);
    const dry=await run('mutate','--dry-run');assert.equal(dry.status,0,dry.stderr);
    const plan=await run('mutate','--plan','normalised','--json');assert.equal(plan.status,0,plan.stderr);assert.equal(JSON.parse(plan.stdout).nodes.length,3);
    const r=await run('mutate','--directory',join(root,'modules','b'));assert.equal(r.status,0,r.stderr);assert.ok((await stat(join(root,'modules','b','created'))).isDirectory());
    await assert.rejects(stat(join(root,'modules','a','created')));
});

test('parallel CLI hard failure blocks its descendants, soft failure releases, independent work continues',async t=>{
    const {root,run}=await fixture(t);
    const hard=await run('hard','-w','3');assert.notEqual(hard.status,0);assert.match(hard.stderr,/exit code 5/);
    await assert.rejects(stat(join(root,'modules','a','afterHard')));
    for(const n of ['b','c'])assert.ok((await stat(join(root,'modules',n,'afterHard'))).isDirectory());
    const soft=await run('soft','--workers','3');assert.notEqual(soft.status,0);assert.match(soft.stderr,/exit code 5/);
    for(const n of ['a','b','c'])assert.ok((await stat(join(root,'modules',n,'afterSoft'))).isDirectory());
});
