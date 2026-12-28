import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readdir,rm,cp,stat,readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {spawnSync,execFileSync} from 'node:child_process';
import {require, ok, workspace, fixture, jestCli} from '../test-support/failing-fixture.mjs';

test('actual Jest uses its persisted failure cache across two Laoban invocations',{skip:!jestCli},async t=>{
    const {root,store,run,success,plan}=await fixture(t,{jest:true});
    await writeFile(join(root,'package.json'),JSON.stringify({name:'fixture',private:true}));
    await writeFile(join(root,'pnpm-workspace.yaml'),'packages:\n  - modules/*\n');
    const b=join(root,'modules','b');
    await writeFile(join(b,'package.json'),JSON.stringify({name:'b',private:true,scripts:{test:'node "'+jestCli+'" --runInBand'},jest:{cacheDirectory:'<rootDir>/.jest-cache'}}));
    await writeFile(join(b,'bad.test.js'),"test('bad',()=>expect(1).toBe(2));test('other',()=>expect(1).toBe(1));\n");
    await writeFile(join(b,'good.test.js'),"test('good',()=>expect(1).toBe(1));\n");
    const failed=await run('test','--build','--module','^b$');assert.notEqual(failed.code,0);
    const before=ok(await store.readStatus()).find(s=>s.attribution.module==='b');
    assert.equal(before.succeeded,false);assert.equal(before.metrics.tests,3);assert.equal(before.metrics.failed,1);
    await writeFile(join(b,'bad.test.js'),"test('fixed',()=>expect(1).toBe(1));test('other',()=>expect(1).toBe(1));\n");
    await success('test','--failing');
    const after=ok(await store.readStatus()).find(s=>s.attribution.module==='b'&&s.succeeded);
    assert.equal(after.metrics.tests,2);assert.equal(after.metrics.suites,1);
    assert.deepEqual((await plan('test')).nodes,[]);
});

// Native Node state is maintained by the runner, not by Laoban's history.
test('Node retry runs only failed tests, then ordinary make and build reset selected modules',async t=>{
    const {root,store}=await fixture(t);
    const env={...process.env,TS_NODE_PROJECT:join(workspace,'tsconfig.json')};delete env.NODE_TEST_CONTEXT;
    const cli=join(workspace,'modules','commands','script','test-support','entry.cjs');
    const run=async(...args)=>{const r=spawnSync(process.execPath,['--conditions=development','--require',require.resolve('ts-node/register/transpile-only'),cli,...args],{cwd:root,env,encoding:'utf8',timeout:60000});assert.ifError(r.error);return {code:r.status,stdout:r.stdout,stderr:r.stderr};};
    const success=async(...args)=>{const r=await run(...args);assert.equal(r.code,0,r.stderr||r.stdout);return r.stdout;};
    const plan=async(...args)=>JSON.parse(await success(...args,'--failing','--dry-run','--json'));
    await writeFile(join(root,'package.json'),JSON.stringify({name:'fixture',private:true}));
    await writeFile(join(root,'pnpm-workspace.yaml'),'packages:\n  - modules/*\n');
    await mkdir(join(root,'.laoban','reporters'));
    await cp(join(workspace,'.laoban','reporters','node-test-json.mjs'),join(root,'.laoban','reporters','node-test-json.mjs'));
    const b=join(root,'modules','b'),a=join(root,'modules','a'),state='.node-test-state.json';
    await writeFile(join(a,state),'untouched');
    await writeFile(join(b,'package.json'),JSON.stringify({name:'b',private:true,scripts:{test:'node --test --test-reporter=spec --test-reporter-destination=stdout --test-reporter=../../.laoban/reporters/node-test-json.mjs --test-reporter-destination=test-results.json'}}));
    const source=passed=>`import {test} from 'node:test';
import assert from 'node:assert/strict';
import {appendFileSync} from 'node:fs';
test('good',()=>{appendFileSync('executed','good\\n')});
test('bad',()=>{appendFileSync('executed','bad\\n');assert.ok(${passed})});
`;
    const executed=async()=>(await readFile(join(b,'executed'),'utf8')).trim().split('\n');
    await writeFile(join(b,'suite.test.mjs'),source(false));
    await writeFile(join(root,'.gitignore'),'.node-test-state.json\n.log\nexecuted\n.laoban/status/\n.laoban/profile/\n.laoban/results/\n.laoban/sessions/\n.laoban/cache/\ntest-results.json\npnpm-lock.yaml\nnode_modules/\n');
    const git=(...args)=>execFileSync('git',['-C',root,...args],{stdio:'pipe'});
    git('init','-q');git('config','user.name','Fixture');git('config','user.email','fixture@example.invalid');git('config','commit.gpgsign','false');git('add','.');git('commit','-qm','initial');
    const first=await run('test','--build','--module','^b$');
    assert.notEqual(first.code,0,first.stdout);
    assert.deepEqual(await executed(),['good','bad']);
    assert.ok((await stat(join(b,state))).isFile());
    const before=ok(await store.readStatus()).find(s=>s.attribution.module==='b');
    assert.equal(before.succeeded,false);assert.equal(before.metrics.tests,2);assert.equal(before.metrics.failed,1);
    await writeFile(join(b,'suite.test.mjs'),source(true));
    const retry=await plan('test');
    assert.equal(retry.nodes.length,2);assert.equal(retry.nodes[0].action.command,'pnpm install');assert.match(retry.nodes[1].action.command,/--test-rerun-failures=/);
    await success('test','--failing');
    assert.deepEqual(await executed(),['good','bad','bad']);
    const after=ok(await store.readStatus()).find(s=>s.attribution.module==='b'&&s.succeeded);
    // Node reports previously passed tests as passes in its native aggregate.
    // The execution marker above proves only the failed body actually ran.
    assert.equal(after.metrics.tests,2);assert.equal(after.metrics.passed,2);assert.equal(after.metrics.failed,0);
    assert.deepEqual((await plan('test')).nodes,[]);
    const make=JSON.parse(await success('test','--make','--module','^b$','--dry-run','--json'));
    assert.deepEqual(make.nodes.map(n=>n.action.command),['pnpm install','rmFile(.node-test-state.json)','pnpm --filter "./modules/b" --fail-if-no-match -r --if-present run test --test-rerun-failures=".node-test-state.json"']);
    await success('test','--make','--module','^b$');
    assert.deepEqual(await executed(),['good','bad','bad','good','bad']);
    await success('test','--build','--module','^b$');
    assert.deepEqual(await executed(),['good','bad','bad','good','bad','good','bad']);
    assert.equal(await readFile(join(a,state),'utf8'),'untouched');
});
