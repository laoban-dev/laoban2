import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,rm,readdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {runCli} from '../test-support/cli-fixture.mjs';

const fixture=async t=>{
    const root=await mkdtemp(join(tmpdir(),'laoban-cli-debt-'));
    t.after(()=>rm(root,{recursive:true,force:true}));
    const marker=join(root,'.laoban');
    await mkdir(marker);
    const put=(name,doc)=>writeFile(join(marker,name),JSON.stringify(doc));
    await put('components.yaml',{execution:{},foundation:{},future:{}});
    await put('shared.yaml',{architecture:{description:'Architecture'},performance:{description:'Performance'}});
    await put('debt-types.yaml',{parents:['shared'],performance:{inScope:false,reason:'Later'}});
    await put('debt.yaml',{execution:{boundary:{type:'architecture',description:'Boundary issue',evidence:'Example'},
        slow:{type:'performance',description:'Deferred issue'}},foundation:{coupling:{type:'architecture',description:'Coupling'}}});
    return {root,marker,put,run:(args,overrides)=>runCli(root,args,overrides)};
};
test('debt CLI text, summary, JSON, filters, inclusive vocabulary and read-only operation',async t=>{
    const {marker,run}=await fixture(t);
    const before=await Promise.all((await readdir(marker)).sort().map(async n=>[n,await readFile(join(marker,n),'utf8')]));
    const good=async args=>{const r=await run(args);assert.equal(r.status,0,r.stderr);return r.stdout;};
    const text=await good(['debt']);
    assert.match(text,/2 finding\(s\).*1 out of scope excluded/);
    assert.match(text,/Boundary issue/);
    assert.match(text,/Evidence: Example/);
    assert.doesNotMatch(text,/Deferred issue/);
    const summary=await good(['debt','--summary']);
    assert.match(summary,/COMPONENT\s+architecture\s+TOTAL/);
    assert.match(summary,/future\s+0\s+0/);
    assert.match(summary,/TOTAL\s+2\s+2/);
    const structured=JSON.parse(await good(['debt','--summary','--json']));
    assert.deepEqual(structured.summary.totals,{architecture:2});
    assert.deepEqual(structured.summary.rows.find(r=>r.component==='future'),{component:'future',counts:{architecture:0},total:0});
    const result=JSON.parse(await good(['debt','--component','execution','--type','performance','--include-out-of-scope','--json']));
    assert.deepEqual(result.components,['execution']);
    assert.deepEqual(result.findings.map(f=>f.id),['slow']);
    assert.deepEqual(result.types,[{name:'performance',description:'Performance',inScope:false,reason:'Later'}]);
    assert.equal(result.excludedOutOfScope,0);
    assert.match(await good(['debt','--include-out-of-scope']),/slow \[performance\] \(out of scope\)/);
    const types=JSON.parse(await good(['debt','types','--json']));
    assert.equal(types.length,2);
    assert.equal(types[1].inScope,false);
    assert.match(await good(['debt','types']),/Reason: Later/);
    for(const args of [['debt','--component','missing'],['debt','--type','missing']]){
        const bad=await run(args);
        assert.notEqual(bad.status,0);assert.match(bad.stderr,/Unknown (component|debt type)/);
    }
    const after=await Promise.all((await readdir(marker)).sort().map(async n=>[n,await readFile(join(marker,n),'utf8')]));
    assert.deepEqual(after,before);
});
test('debt command reports invalid authored debt before filters; invalid debt does not affect ordinary scripts',async t=>{
    const {run,put,root}=await fixture(t);
    await put('debt.yaml',{execution:{bad:{type:'missing',description:'x'}}});
    const bad=await run(['debt','--component','foundation','--json']);
    assert.notEqual(bad.status,0);
    assert.match(bad.stderr,/unknown debt type missing/);
    assert.equal(bad.stdout,'');
    const vocabulary=await run(['debt','types','--json']);
    assert.equal(vocabulary.status,0,vocabulary.stderr);
    assert.equal(JSON.parse(vocabulary.stdout).length,2);
    await writeFile(join(root,'module.laoban.yaml'),JSON.stringify({name:'test-module',component:'execution'}));
    await put('laoban.yaml',{scripts:{probe:{description:'Probe',script:'global:echo probe'}}});
    const r=await run(['probe','--dry-run']);
    assert.equal(r.status,0,r.stderr);
});

test('debt reports automatically use global clipboard output, including JSON and types',async t=>{
    const {run,put}=await fixture(t);
    const copied=[], copyToClipboard=async text=>{copied.push(text);};
    for(const args of [['debt','--clip'],['debt','--json','--clip'],['debt','types','--json','--clip']]){
        const result=await run(args,{copyToClipboard});
        assert.equal(result.status,0,result.stderr);
        assert.equal(copied.at(-1),result.stdout);
    }
    assert.equal(copied.length,3);
    await put('debt.yaml',{execution:{bad:{type:'missing',description:'x'}}});
    const bad=await run(['debt','--clip'],{copyToClipboard});
    assert.notEqual(bad.status,0);
    assert.equal(copied.length,3);
});
