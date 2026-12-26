import {test} from 'node:test';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {mkdir,mkdtemp,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
const {runCli}=require('../test-support/cli-fixture');
const testFormats=require('@laoban/config-discovery').standardFileFormats(require('@laoban/yaml-format').yamlFileFormat);
const {memoryCli,memoryCommand}=require('@laoban/cli-transport');
const {registerCommands}=require('../src/commands');
const workspace=fileURLToPath(new URL('../../../',import.meta.url));

test('composition registers history and patch commands exactly once without filesystem services',()=>{
    const root=memoryCommand('laoban');
    registerCommands(memoryCli,root,{formats:testFormats,});
    const admin=root.children.find(c=>c.name==='admin');
    for(const name of ['status','profile','metrics','sessions','migration']){
        assert.equal(admin.children.filter(c=>c.name===name).length,1,name);
    }
    const patch=root.children.find(c=>c.name==='patch');
    for(const name of ['status','inbox','receive','verify'])assert.equal(patch.children.filter(c=>c.name===name).length,1,name);
});

test('make filters history changes to history and its consumers; unrelated work excludes history',async()=>{
    // This test runs against the real checkout, but its planning inputs must
    // be deterministic. A developer's local profile history is not a fixture.
    const {value}=require('@laoban/errors');
    const plan=async(path,profiles=[])=>{
        const result=await runCli(workspace,['check','--make','--dry-run','--json'],{
            changes:async()=>({kind:'paths',baseline:'working-tree',paths:[path]}),
            observationSource:()=>({readProfile:async()=>value(profiles),readStatus:async()=>value([])})
        });
        assert.equal(result.status,0,result.stderr);
        return JSON.parse(result.stdout);
    };
    const changed='modules/commands/history/src/history-command.ts';
    const profiles=[
        ['@laoban/command-history','modules/commands/history',1830],
        ['laoban','modules/cli',65970]
    ].map(([module,directory,ms])=>({schemaVersion:1,session:'2026-12-25-001-test',instance:module,
        invocation:'test',script:'test',step:2,directory,finishedAt:'2026-12-25T00:00:00Z',durationNs:ms*1e6,
        attribution:{project:'@laoban/laoban2',module,component:null}}));
    const expected=['./modules/cli','./modules/commands/history','./modules/commands/patch','./modules/commands/workflows'];
    const filters=node=>[...node.action.command.matchAll(/--filter "([^"]+)"/g)].map(m=>m[1]);
    const combined=await plan(changed),split=await plan(changed,profiles);
    for(const history of [combined,split]){
        assert.deepEqual(history.impact.changed,['@laoban/command-history']);
        assert.deepEqual(history.impact.affected,['@laoban/command-history','@laoban/command-patch','@laoban/command-workflows','laoban']);
        const builds=history.nodes.filter(n=>/pnpm .*run build/.test(n.action.command));
        const tests=history.nodes.filter(n=>/pnpm .*run test/.test(n.action.command));
        assert.equal(builds.length,1);
        assert.deepEqual(builds.flatMap(filters).sort(),expected);
        // The exact same selected modules must each be tested once, no matter
        // how many profile-guided producer groups the scheduler receives.
        assert.deepEqual(tests.flatMap(filters).sort(),expected);
    }
    const testCommands=p=>p.nodes.filter(n=>/pnpm .*run test/.test(n.action.command));
    assert.equal(testCommands(combined).length,1);
    assert.deepEqual(testCommands(split).map(filters),[['./modules/cli'],['./modules/commands/history','./modules/commands/patch','./modules/commands/workflows']]);
    const zip=await plan('modules/capabilities/zip/src/index.ts');
    assert.ok(zip.impact.affected.includes('@laoban/zip'));
    assert.ok(zip.impact.affected.includes('laoban'));
    assert.ok(!zip.impact.affected.includes('@laoban/command-history'));
    assert.ok(!zip.impact.affected.includes('@laoban/command-support'));
    assert.ok(zip.impact.affected.includes('@laoban/command-zip'));
    assert.ok(!zip.impact.affected.includes('@laoban/command-script'));
    const workflows=await plan('modules/commands/workflows/test/profile-partition.test.mjs');
    assert.deepEqual(workflows.impact.affected,['@laoban/command-workflows']);
    const inspect=await plan('modules/commands/inspect/src/module-graph.ts');
    assert.ok(inspect.impact.affected.includes('@laoban/command-inspect'));
    assert.ok(inspect.impact.affected.includes('laoban'));
    assert.ok(!inspect.impact.affected.includes('@laoban/command-script'));
    const migration=await plan('modules/commands/migration/src/migration-project.ts');
    assert.deepEqual(migration.impact.affected,['@laoban/command-migration','laoban']);
    assert.ok(!migration.impact.affected.includes('@laoban/command-inspect'));
    const session=await plan('modules/capabilities/session/src/session.ts');
    assert.ok(session.impact.affected.includes('@laoban/command-history'));
    assert.ok(session.impact.affected.includes('laoban'));
    assert.ok(!session.impact.affected.includes('@laoban/command-support'));
});

test('shared command support runtime and test dependencies stay at the CLI foundation',()=>{
    const pkg=require('../../commands/support/package.json');
    assert.deepEqual(Object.keys(pkg.dependencies).sort(),['@laoban/errors','@laoban/observability']);
    assert.deepEqual(Object.keys(pkg.devDependencies),['@laoban/cli-commander']);
    const commandNames=['clean','history','init','inspect','migration','patch','script','update','zip'];
    const cli=require('../package.json');
    assert.deepEqual(Object.keys(cli.dependencies).filter(n=>n.startsWith('@laoban/command-')).sort(),
        [...commandNames,'support'].map(n=>'@laoban/command-'+n).sort());
    for(const name of [...commandNames,'workflows']){
        const pkg=require('../../commands/'+name+'/package.json');
        for(const cliName of ['laoban','@laoban/cli']){
            assert.ok(!Object.hasOwn(pkg.dependencies,cliName),name);
            assert.ok(!Object.hasOwn(pkg.devDependencies,cliName),name);
        }
        assert.ok(!Object.hasOwn(pkg.dependencies,'@laoban/command-workflows'),name);
        assert.equal(pkg.private,name==='workflows',name);
    }
    const script=require('../../commands/script/package.json');
    assert.deepEqual(Object.keys(script.dependencies).filter(n=>n.startsWith('@laoban/command-')),['@laoban/command-support']);
    assert.deepEqual(Object.keys(require('../../commands/workflows/package.json').dependencies),[]);
    const history=require('../../commands/history/package.json');
    for(const cliName of ['laoban','@laoban/cli']){
        assert.ok(!Object.hasOwn(history.dependencies,cliName));
        assert.ok(!Object.hasOwn(history.devDependencies,cliName));
    }
});

test('root CLI passes the clipboard service to the history command',async t=>{
    const root=await mkdtemp(join(tmpdir(),'laoban-cli-clip-'));t.after(()=>rm(root,{recursive:true,force:true}));
    const id='2026-12-25-001-check',owner=join(root,'.laoban','sessions',id,'logs','module-test');
    await mkdir(owner,{recursive:true});await writeFile(join(owner,'test.log'),'test output 日本語');
    const plain=await runCli(root,['log','-p','test']);assert.equal(plain.status,0,plain.stderr);
    const copied=[];
    const r=await runCli(root,['log','-p','test','--clip'],{copyToClipboard:async text=>{copied.push(text);}});
    assert.equal(r.status,0,r.stderr);assert.equal(r.stdout,plain.stdout);
    assert.deepEqual(copied,[plain.stdout]);assert.match(copied[0],/test output 日本語/);
});


test('self-hosted pwd is an ordinary script and does not require initialisation',async()=>{
    const result=await runCli(workspace,['pwd','--local','--module','^laoban$','--dry-run','--json']);
    assert.equal(result.status,0,result.stderr);
    const {nodes}=JSON.parse(result.stdout);
    assert.equal(nodes.length,1);
    assert.equal(nodes[0].target.module,'laoban');
    assert.equal(nodes[0].action.executor,'file');
    assert.equal(nodes[0].action.command,'pwd');
    const local=await runCli(workspace,['pwd','--local','--module','^laoban$']);
    assert.equal(local.status,0,local.stderr);
    assert.equal(local.stdout.trim().replaceAll('\\','/'),join(workspace,'modules','cli').replaceAll('\\','/'));
});
