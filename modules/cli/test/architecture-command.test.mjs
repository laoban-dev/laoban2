import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import {runCli} from '../test-support/cli-fixture.mjs';

const workspace=async t=>{
    const root=await mkdtemp(join(tmpdir(),'laoban-architecture-'));t.after(()=>rm(root,{recursive:true,force:true}));
    const write=async(file,text)=>{const path=join(root,...file.split('/'));await mkdir(dirname(path),{recursive:true});await writeFile(path,text);};
    const common=await readFile(new URL('../../../.laoban/bundles/common.yaml',import.meta.url),'utf8');
    await write('.laoban/bundles/common.yaml',common);
    const settings=architecture=>write('.laoban/laoban.yaml','name: demo\nparents: [bundles/common]\nscripts:\n  compile:\n    script: global:echo compile\n  test:\n    script: global:echo test\n'+architecture);
    await settings('');
    await write('.laoban/components.yaml','core: {dependsOn: []}\n');
    await write('a/module.laoban.yaml','name: a\nlanguage: typescript\ncomponent: core\n');
    await write('b/module.laoban.yaml','name: b\nlanguage: typescript\ncomponent: core\n');
    await write('a/src/index.ts','export const ok = () => 1;');
    await write('b/src/index.ts','import fs from "node:fs";\nexport class Bad extends Error {}');
    await write('b/test/bad.test.ts','class TestOnly {}');
    await write('b/dist/index.js','class Generated {}');
    await write('nested/.laoban/laoban.yaml','name: nested\n');
    await write('nested/module.laoban.yaml','name: nested\nlanguage: typescript\n');
    await write('nested/src/index.ts','class Hidden {}');
    return {root,write,settings};
};
const command=(root,...args)=>runCli(root,['admin','architecture',...args]);
test('disabled is successful without source acquisition; enabled report fails with all findings, and exact exceptions work',async t=>{
    const {root,write,settings}=await workspace(t);
    const disabled=await runCli(root,['admin','architecture','--json'],{architectureSources:{
        list:async()=>assert.fail('disabled must not list'),read:async()=>assert.fail('disabled must not read')
    }});
    assert.equal(disabled.status,0,disabled.stderr);
    assert.deepEqual(JSON.parse(disabled.stdout),{policies:[],moduleCount:2,violations:[],exceptions:[]});
    await settings('architecture: {policies: [components, hexagonal, no-classes, no-implementation-inheritance]}\n');
    const failed=await command(join(root,'a'),'--json');
    assert.equal(failed.status,1);
    const r=JSON.parse(failed.stdout);
    assert.equal(r.moduleCount,2);
    assert.deepEqual(r.violations.map(v=>v.code),['external-import','class','implementation-inheritance']);
    assert.ok(r.violations.every(v=>v.file==='b/src/index.ts'));
    assert.match(failed.stderr,/Architecture check failed: 3 violation/);
    await write('b/module.laoban.yaml','name: b\nlanguage: typescript\ncomponent: core\nroles: [adapter]\n');
    await settings('architecture:\n  policies: [components, hexagonal, no-classes, no-implementation-inheritance]\n  classWhitelist: [{file: b/src/index.ts, name: Bad, why: external API}]\n  inheritanceWhitelist: [{file: b/src/index.ts, name: Bad, why: external API}]\n');
    const passed=await command(root,'--json');
    assert.equal(passed.status,0,passed.stderr);
    const green=JSON.parse(passed.stdout);assert.deepEqual(green.violations,[]);assert.equal(green.exceptions.length,2);
    await settings('architecture: {policies: [typo]}\n');
    const invalid=await command(root,'--json');assert.equal(invalid.status,1);assert.match(invalid.stderr,/known policies/);
});

test('ordinary check plans opt in once even when make selects no impacted modules or only one selected module',async t=>{
    const {root,settings}=await workspace(t);
    const plan=async()=> {
        const r=await runCli(root,['check','--make','--module','^a$','--dry-run','--json'],{
            changes:async()=>({kind:'paths',baseline:'working-tree',paths:[]})
        });
        assert.equal(r.status,0,r.stderr);return JSON.parse(r.stdout);
    };
    assert.equal((await plan()).nodes.some(n=>n.action.command.includes('admin metrics check')),false);
    await settings('architecture: {policies: [hexagonal]}\n');
    const enabled=await plan(),nodes=enabled.nodes.filter(n=>n.action.command.includes('admin metrics check'));
    assert.equal(nodes.length,1);assert.deepEqual(nodes[0].members,['a']);assert.equal(nodes[0].singleton,true);
    assert.equal(nodes[0].action.stopOnError,true);assert.equal(nodes[0].action.status,true);
    await settings('architecture: false\n');
    assert.equal((await plan()).nodes.some(n=>n.action.command.includes('admin metrics check')),false);
});

test('architecture text views group the same complete findings and retain the failing exit code',async t=>{
    const {root,settings}=await workspace(t);
    await settings('architecture: {policies: [components, hexagonal, no-classes, no-implementation-inheritance]}\n');
    const defaultReport=await command(root);
    assert.equal(defaultReport.status,1);
    assert.match(defaultReport.stdout,/Component: core \(3 violations\)\n  Module: b \[b\] \(3 violations\)/);
    assert.match(defaultReport.stdout,/src\/index.ts:1: \[hexagonal\/external-import\]/);
    const byModule=await command(root,'--by','module');
    assert.equal(byModule.status,1);
    assert.match(byModule.stdout,/Module: b \[core \| b\] \(3 violations\)/);
    assert.doesNotMatch(byModule.stdout,/Component: core/);
    const byDefect=await command(root,'--by','defect');
    assert.equal(byDefect.status,1);
    for(const defect of ['hexagonal/external-import','no-classes/class','no-implementation-inheritance/implementation-inheritance'])
        assert.ok(byDefect.stdout.includes('Defect: '+defect+' (1 violation)'));
    const matrix=await command(root,'--summary');
    assert.equal(matrix.status,1);
    assert.deepEqual(matrix.stdout.trim().split('\n').slice(1).map(line=>line.trim().split(/\s{2,}/)),[
        ['COMPONENT','external-import','class','implementation-inheritance','TOTAL'],
        ['core','1','1','1','3'],
        ['TOTAL','1','1','1','3']
    ]);
    const moduleMatrix=await command(root,'--by','module','--summary');
    assert.equal(moduleMatrix.status,1);
    assert.deepEqual(moduleMatrix.stdout.trim().split('\n').slice(1).map(line=>line.trim().split(/\s{2,}/)),[
        ['MODULE','external-import','class','implementation-inheritance','TOTAL'],
        ['b','1','1','1','3'],
        ['TOTAL','1','1','1','3']
    ]);
    const summary=await command(root,'--by','defect','--summary');
    assert.equal(summary.status,1);
    assert.doesNotMatch(summary.stdout,/Module: b|src\/index\.ts/);
    assert.equal(summary.stdout.split('\n').filter(line=>line.startsWith('Defect: ')).length,3);
    const json=await command(root,'--json');
    assert.equal(json.status,1);
    assert.deepEqual(JSON.parse(json.stdout).violations.map(v=>v.code),['external-import','class','implementation-inheritance']);
    for(const args of [['--by','invalid'],['--json','--summary'],['--json','--by','module']]){
        const invalid=await command(root,...args);
        assert.equal(invalid.status,1);
        assert.equal(invalid.stdout,'');
        assert.match(invalid.stderr,/Unknown architecture grouping|text report options/);
    }
});

const policy=(mode,values)=>JSON.stringify({architecture:{hexagonal:{enforcement:mode,...(values?{values}:{})}}});
const quality=(root,...args)=>runCli(root,['admin','metrics','check',...args]);
const ratchet=(root,...args)=>runCli(root,['admin','metrics','ratchet',...args]);

test('ambient Node technology is visible as its own defect column and participates in ratchet enforcement',async t=>{
    const {root,write}=await workspace(t);
    await write('b/src/index.ts','import fs from "node:fs";\nconst cwd = process.cwd();\nconst b=Buffer.from(cwd);\nprocess.exitCode = 0;\n');
    await write('b/test/globals.test.ts','process.exitCode = 0; Buffer.from("test");');
    await write('.laoban/metrics.yaml',policy('ratchet',{core:1}));
    const summary=await command(root,'--summary');
    assert.equal(summary.status,1,summary.stderr);
    assert.match(summary.stdout,/COMPONENT\s+external-global\s+external-import\s+TOTAL/);
    assert.match(summary.stdout,/core\s+2\s+1\s+3/);
    const detail=await command(root,'--json');
    const result=JSON.parse(detail.stdout);
    assert.deepEqual(result.violations.filter(v=>v.code==='external-global').map(v=>[v.file,v.line,v.message]),[
        ['b/src/index.ts',2,'behaviour module references external global process'],
        ['b/src/index.ts',3,'behaviour module references external global Buffer']
    ]);
    assert.deepEqual(result.measurements.architecture.hexagonal.values,{'@workspace':0,core:3});
    assert.ok(result.decisions.some(d=>d.scope==='core'&&d.status==='error'&&d.limit===1));
    await write('b/module.laoban.yaml','name: b\nlanguage: typescript\ncomponent: core\nroles: [adapter]\n');
    const allowed=await command(root,'--json');
    assert.equal(allowed.status,0,allowed.stderr);
    assert.deepEqual(JSON.parse(allowed.stdout).violations,[]);
});

test('new metrics config is opt-in, ignores unused acquisition, checks each component, and preserves detailed architecture output',async t=>{
    const {root,write,settings}=await workspace(t);
    const config=mode=>write('.laoban/metrics.yaml',policy(mode,{core:1}));
    await write('.laoban/metrics.yaml',policy('ignore'));
    const disabled=await runCli(root,['admin','metrics','check','--json'],{
        architectureSources:{list:async()=>assert.fail('ignore must never acquire'),read:async()=>assert.fail('ignore must never read')},
        architectureLanguages:()=>assert.fail('ignore must not load language adapters')
    });
    assert.equal(disabled.status,0,disabled.stderr);
    assert.deepEqual(JSON.parse(disabled.stdout).measurements,{architecture:{}});
    await write('.laoban/metrics.yaml',policy('warning'));
    const warned=await quality(root,'--json');assert.equal(warned.status,0,warned.stderr);
    assert.match(warned.stderr,/Warning: architecture.hexagonal \[core\]/);
    assert.equal(JSON.parse(warned.stdout).metrics['architecture.hexagonal.core'],1);
    await config('ratchet');
    const accepted=await command(root,'--summary');assert.equal(accepted.status,0,accepted.stderr);
    assert.match(accepted.stdout,/Architecture: 1 violation/);assert.match(accepted.stdout,/Enforcement: passed/);
    await write('a/module.laoban.yaml','name: a\nlanguage: typescript\ncomponent: other\n');
    // Improvement in core cannot be swapped for new debt in other.
    await write('b/src/index.ts','export const ok = 1;');
    await write('a/src/index.ts','import fs from "node:fs";');
    const failed=await command(root,'--json');assert.equal(failed.status,1);
    const result=JSON.parse(failed.stdout);
    assert.deepEqual(result.measurements.architecture.hexagonal.values,{'@workspace':0,core:0,other:1});
    assert.ok(result.decisions.some(d=>d.scope==='other'&&d.status==='error'&&d.limit===0));
    assert.equal(result.violations.length,1);
    await write('.laoban/metrics.yaml',policy('gate'));
    assert.equal((await quality(root)).status,1);
    await settings('architecture: {policies: [hexagonal]}\n');
    const conflict=await quality(root);assert.equal(conflict.status,1);assert.match(conflict.stderr,/do not configure both/);
});

test('ratchet maintenance is explicit, preserves other modes and refuses ambiguous flags or incomplete evidence',async t=>{
    const {root,write}=await workspace(t);
    const file=join(root,'.laoban','metrics.yaml');
    const read=async()=>readFile(file,'utf8');
    const raw='# Retain this policy explanation\narchitecture:\n  hexagonal:\n    enforcement: ratchet # deliberate debt\n  no-classes:\n    enforcement: warning\n  components:\n    enforcement: gate\n';
    await write('.laoban/metrics.yaml',raw);
    const uninitialised=await quality(root,'--json');assert.equal(uninitialised.status,1);assert.match(uninitialised.stderr,/--initial/);
    assert.equal(await read(),raw); // check is never a write
    for(const flags of [[],['--initial','--force'],['--tighten']]){
        const invalid=await ratchet(root,...flags);assert.equal(invalid.status,1,JSON.stringify(flags));assert.equal(await read(),raw);
    }
    const failed=await runCli(root,['admin','metrics','ratchet','--initial'],{
        architectureSources:{list:async()=>({errors:['simulated incomplete discovery']}),read:async()=>assert.fail('no listed files')}
    });
    assert.equal(failed.status,1);assert.match(failed.stderr,/incomplete discovery/);assert.equal(await read(),raw);
    const initial=await ratchet(root,'--initial');assert.equal(initial.status,0,initial.stderr);assert.match(initial.stdout,/core\]: uninitialised -> 1/);
    const baseline=await read();
    assert.match(baseline,/core: 1/);
    assert.match(baseline,/# Retain this policy explanation/);assert.match(baseline,/# deliberate debt/);
    assert.match(baseline,/no-classes:\s+enforcement: warning/);
    assert.match(baseline,/components:\s+enforcement: gate/);
    assert.equal((await ratchet(root,'--initial')).status,0);assert.equal(await read(),baseline);
    await write('b/src/index.ts','export const ok = 1;');
    const tighten=await ratchet(root,'--tighten');assert.equal(tighten.status,0,tighten.stderr);assert.match(tighten.stdout,/core\]: 1 -> 0/);
    const tighter=await read();assert.notEqual(tighter,baseline);
    await write('b/src/index.ts','import fs from "node:fs";');
    assert.equal((await quality(root)).status,1);
    assert.equal((await ratchet(root,'--tighten')).status,0);assert.equal(await read(),tighter);
    const force=await ratchet(root,'--force');assert.equal(force.status,0,force.stderr);assert.match(force.stdout,/core\]: 0 -> 1 \(REGRESSION ACCEPTED\)/);
    assert.equal((await quality(root)).status,0);
    assert.equal(await read(),baseline); // comment-preserving edits leave unrelated fields alone
});

test('failed acquisition cannot become accepted debt or publish a false numeric zero',async t=>{
    const {root,write}=await workspace(t);
    for(const mode of ['warning','ratchet','gate']){
        await write('.laoban/metrics.yaml',policy(mode,mode==='ratchet'?{core:99}:undefined));
        const observed=await runCli(root,['admin','metrics','check','--json'],{
            architectureSources:{list:async()=>({errors:['cannot list sources']}),read:async()=>assert.fail('no sources')}
        });
        assert.equal(observed.status,mode==='warning'?0:1);
        const r=JSON.parse(observed.stdout);
        assert.deepEqual(r.metrics,{});
        assert.deepEqual(r.measurements.architecture.hexagonal.errors,['cannot list sources']);
        assert.ok(r.evidence.architecture.violations.some(v=>v.code==='acquisition-failed'));
    }
});

test('new config plans the singleton without make impact, and check/publication record actual results before failing',async t=>{
    const {root,write,settings}=await workspace(t);
    const {sourcePreload}=await import('../test-support/cli-fixture.mjs');
    const {fileURLToPath}=await import('node:url');
    const cli=fileURLToPath(new URL('../src/index.ts',import.meta.url));
    const releaseCli=[process.execPath,...sourcePreload,cli].map(s=>'"'+s+'"').join(' ');
    await settings('variables:\n  releaseCli: '+JSON.stringify(releaseCli)+'\n');
    const common=await readFile(new URL('../../../.laoban/bundles/common.yaml',import.meta.url),'utf8');
    await write('.laoban/bundles/common.yaml',common.replace('global:pnpm laoban admin metrics --script test --session current','global:echo test summary'));
    await write('.laoban/version.yaml','version: "2.0.0"\nalpha: 0\nbeta: 0\nrc: 0\n');
    await write('.laoban/metrics.yaml',policy('ratchet',{core:1}));
    const planned=await runCli(root,['check','--module','^a$','--make','--dry-run','--json'],{
        changes:async()=>({kind:'paths',baseline:'working-tree',paths:[]})
    });
    assert.equal(planned.status,0,planned.stderr);
    const nodes=JSON.parse(planned.stdout).nodes.filter(n=>n.action.command.includes('admin metrics check'));
    assert.equal(nodes.length,1);assert.equal(nodes[0].singleton,true);
    assert.deepEqual(nodes[0].members,['a']);
    const check=await runCli(root,['check','--build','--module','^a$']);
    assert.equal(check.status,0,check.stderr+'\n'+check.stdout);
    const archived=join(root,'.laoban','results','quality-metrics.json');
    const good=JSON.parse(await readFile(archived,'utf8'));
    assert.equal(good.status,true);
    assert.equal(good.metrics['architecture.hexagonal.core'],1);
    assert.ok(good.warnings.some(w=>w.includes('core')));
    const history=await runCli(root,['admin','metrics','--script','qualityCheck','--json']);
    assert.equal(history.status,0,history.stderr);assert.ok(JSON.parse(history.stdout).rows.some(row=>row.metrics['architecture.hexagonal.core']===1));
    const copied=[];
    const text=await runCli(root,['admin','metrics','--script','qualityCheck']);
    const clipped=await runCli(root,['admin','metrics','--script','qualityCheck','--clip'],{copyToClipboard:async s=>{copied.push(s);}});
    assert.equal(clipped.status,0,clipped.stderr);assert.equal(clipped.stdout,text.stdout);assert.deepEqual(copied,[text.stdout]);
    assert.match(clipped.stdout,/— architecture/);assert.match(clipped.stdout,/core\s+1/);
    // A second violation is outside the selected module. Enforcement still fails.
    await write('b/src/index.ts','import fs from "node:fs";\nimport path from "node:path";');
    const bad=await runCli(root,['check','--build','--module','^a$']);assert.equal(bad.status,1);
    const failed=JSON.parse(await readFile(archived,'utf8'));assert.equal(failed.status,false);
    assert.equal(failed.metrics['architecture.hexagonal.core'],2);
    assert.ok(failed.errors.some(e=>e.includes('limit 1')));
    const release=await runCli(root,['publish','--build']);
    assert.equal(release.status,1);
    assert.match(release.stdout+release.stderr,/Quality metrics check failed|architecture.hexagonal/);
    assert.doesNotMatch(release.stdout+release.stderr,/not a git repository|git fetch/);
    const published=JSON.parse(await readFile(archived,'utf8'));assert.equal(published.status,false);
    assert.equal(published.metrics['architecture.hexagonal.core'],2);
});

test('quality subcommands honour directory, reject history selectors, and retain enforcement when recording fails',async t=>{
    const {root,write}=await workspace(t);
    await write('.laoban/metrics.yaml',policy('gate'));
    const redirected=await runCli(tmpdir(),['admin','metrics','check','--directory',root,'--json']);
    assert.equal(redirected.status,1);assert.equal(JSON.parse(redirected.stdout).metrics['architecture.hexagonal.core'],1);
    const selector=await runCli(root,['admin','metrics','check','--module','a']);
    assert.equal(selector.status,1);assert.match(selector.stderr,/complete workspace/);
    const failed=await runCli(root,['admin','metrics','check','--record'],{createQualityReport:async()=>{throw Error('disk full');}});
    assert.equal(failed.status,1);assert.match(failed.stderr,/Quality metrics check failed/);assert.match(failed.stderr,/disk full/);
    const warning=await runCli(root,['admin','metrics','check','--json'],{architectureLanguages:()=>{throw Error('adapter unavailable');}});
    assert.equal(warning.status,1);assert.match(warning.stderr,/adapter unavailable/);
    assert.deepEqual(JSON.parse(warning.stdout).metrics,{});
});

test('live metrics check honours global --clip in text and JSON, even on enforcement failure',async t=>{
    const {root,write}=await workspace(t);
    await write('.laoban/metrics.yaml',policy('gate'));
    const copied=[],copyToClipboard=async text=>{copied.push(text);};
    const run=(flags,overrides={})=>runCli(root,['admin','metrics','check',...flags],{copyToClipboard,...overrides});
    for(const flags of [[],['--json']]){
        const plain=await run(flags);assert.equal(plain.status,1);assert.match(plain.stderr,/Quality metrics check failed/);
        const n=copied.length;
        const clipped=await run([...flags,'--clip']);assert.equal(clipped.status,1);
        assert.equal(clipped.stdout,plain.stdout);assert.equal(clipped.stderr,plain.stderr);
        assert.deepEqual(copied.slice(n),[plain.stdout]);
    }
    const before=copied.length;
    const error=await run(['--clip'],{copyToClipboard:async()=>{throw Error('busy');}});
    assert.equal(error.status,1);assert.match(error.stderr,/Quality metrics check failed/);assert.match(error.stderr,/Copy stdout to clipboard.*busy/);
    assert.equal(error.stdout,(await run([])).stdout);
    await write('.laoban/metrics.yaml',policy('ratchet'));
    const initial=await runCli(root,['admin','metrics','ratchet','--initial','--clip'],{copyToClipboard});
    assert.equal(initial.status,0,initial.stderr);assert.match(initial.stdout,/uninitialised -> 1/);
    assert.deepEqual(copied.slice(before),[initial.stdout]);
    assert.match(await readFile(join(root,'.laoban','metrics.yaml'),'utf8'),/core: 1/);
});
