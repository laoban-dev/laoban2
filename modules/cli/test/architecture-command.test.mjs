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
    assert.equal((await plan()).nodes.some(n=>n.action.command.includes('admin architecture')),false);
    await settings('architecture: {policies: [hexagonal]}\n');
    const enabled=await plan(),nodes=enabled.nodes.filter(n=>n.action.command.includes('admin architecture'));
    assert.equal(nodes.length,1);assert.deepEqual(nodes[0].members,['a']);assert.equal(nodes[0].singleton,true);
    assert.equal(nodes[0].action.stopOnError,true);assert.equal(nodes[0].action.status,true);
    await settings('architecture: false\n');
    assert.equal((await plan()).nodes.some(n=>n.action.command.includes('admin architecture')),false);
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
