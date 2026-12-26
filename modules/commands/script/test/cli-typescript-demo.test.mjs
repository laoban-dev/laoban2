import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import {mkdtemp, writeFile, mkdir, readFile, rm, cp} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join, basename} from 'node:path';
import {runCli} from '../test-support/cli-fixture.mjs';

test('TypeScript demo delegates compilation and testing to native workspace commands',async t=>{
    const demo=await mkdtemp(join(tmpdir(),'laoban-typescript-plan-'));t.after(()=>rm(demo,{recursive:true,force:true}));
    await cp(fileURLToPath(new URL('../../../../demos/typescript/',import.meta.url)),demo,{recursive:true,filter:source=>!['node_modules','dist','.git'].includes(basename(source))});
    for(const select of [[],['-m','^@demo/hello$']]){
        const plan=async(...args)=>{
            const r=await runCli(demo,['check','--directory',demo,...select,...args,'--dry-run','--json']);
            assert.equal(r.status,0,r.stderr);return JSON.parse(r.stdout);
        };
        const p=await plan();assert.deepEqual(p,await plan('--make'));
        const prep=p.nodes.filter(n=>n.target.scope==='module');
        assert.equal(prep.length,select.length?1:3);
        assert.ok(prep.every(n=>n.action.command==='rmFile(.node-test-state.json)'&&n.action.status===false));
        const native=p.nodes.filter(n=>n.target.scope==='workspace');
        assert.deepEqual(p.options,{mode:'make',clean:false});
        assert.deepEqual(native.map(n=>[n.target.scope,n.target.module,n.action.command]),[
            ['workspace',null,'pnpm install'],
            ['workspace',null,select.length?'pnpm --filter "./modules/hello" --fail-if-no-match -r run build':'pnpm -r run build'],['workspace',null,select.length?'pnpm --filter "./modules/hello" --fail-if-no-match -r --if-present run test --test-rerun-failures=".node-test-state.json"':'pnpm -r --if-present run test --test-rerun-failures=".node-test-state.json"']
        ]);
        assert.equal(p.generations.length,4);
        assert.equal(p.edges.length,prep.length*2+1);
        for(const n of prep){assert.ok(p.edges.some(e=>e.from===n.id&&e.to===native[1].id));assert.ok(p.edges.some(e=>e.from===native[2].id&&e.to===n.id));}
        assert.ok(native.every(n=>n.action.directory.replaceAll('\\','/').replace(/\/$/,'')===demo.replaceAll('\\','/').replace(/\/$/,'')));
        const built=await plan('--build');assert.deepEqual(built.options,{mode:'build',clean:false});
        assert.deepEqual(built.nodes,p.nodes);
    }
    // Establish a real Git baseline in the copied demo and add an independent
    // module. Only that changed module should run either native command.
    await mkdir(join(demo,'modules','independent'),{recursive:true});
    await writeFile(join(demo,'modules','independent','module.laoban.yaml'),'name: independent\nlanguage: typescript\n');
    const git=(...args)=>execFileSync('git',['-C',demo,...args],{stdio:'pipe'});
    git('init','-q');git('config','user.name','Fixture');git('config','user.email','fixture@example.invalid');git('config','commit.gpgsign','false');
    git('add','.');git('commit','-qm','initial');
    await writeFile(join(demo,'modules','independent','changed.txt'),'dirty');
    const inspect=async(...args)=>{
        const r=await runCli(demo,['check','--directory',demo,...args,'--dry-run','--json']);
        assert.equal(r.status,0,r.stderr);return JSON.parse(r.stdout);
    };
    assert.deepEqual((await inspect()).nodes.filter(n=>n.target.scope==='workspace').map(n=>n.action.command),[
        'pnpm install',
        'pnpm --filter "./modules/independent" --fail-if-no-match -r run build',
        'pnpm --filter "./modules/independent" --fail-if-no-match -r --if-present run test --test-rerun-failures=".node-test-state.json"'
    ]);
    assert.equal((await inspect('-m','^@demo/hello$')).nodes.length,0);
    // domain depends on utilities; hello consumes both. Updating domain must
    // select domain + hello, not utilities or the independent module.
    git('add','.');git('commit','-qm','independent changed');
    await writeFile(join(demo,'modules','domain','changed.txt'),'dirty');
    const affected=await inspect();
    assert.deepEqual(affected.impact,{changed:['@demo/domain'],affected:['@demo/domain','@demo/hello'],reason:'working-tree'});
    const filter='pnpm --filter "./modules/domain" --filter "./modules/hello" --fail-if-no-match';
    assert.deepEqual(affected.nodes.filter(n=>n.target.scope==='workspace').map(n=>n.action.command),['pnpm install',filter+' -r run build',filter+' -r --if-present run test --test-rerun-failures=".node-test-state.json"']);
    assert.deepEqual((await inspect('-m','^@demo/hello$')).nodes.filter(n=>n.target.scope==='workspace').map(n=>n.action.command),[
        'pnpm install',
        'pnpm --filter "./modules/hello" --fail-if-no-match -r run build',
        'pnpm --filter "./modules/hello" --fail-if-no-match -r --if-present run test --test-rerun-failures=".node-test-state.json"'
    ]);
    assert.equal((await inspect('-m','^@demo/utilities$')).nodes.length,0);
    assert.deepEqual((await inspect('--build')).nodes.filter(n=>n.target.scope==='workspace').map(n=>n.action.command),['pnpm install','pnpm -r run build','pnpm -r --if-present run test --test-rerun-failures=".node-test-state.json"']);
    // A narrowed selection for a directory containing a glob or shell
    // metacharacter must fail, not widen the native command.
    const unsafe=join(demo,'modules','bad&name');
    await mkdir(unsafe);await writeFile(join(unsafe,'module.laoban.yaml'),'name: unsafe\nlanguage: typescript\n');
    const bad=await runCli(demo,['check','--directory',demo,'--build','-m','^unsafe$','--dry-run']);
    assert.notEqual(bad.status,0);assert.match(bad.stderr,/required pattern/);
});
