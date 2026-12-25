import {test} from 'node:test';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {runCli} from '../test-support/cli-fixture.mjs';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
const {memoryCli,memoryCommand}=require('@laoban/cli-transport');
const {registerCommands}=require('../src/commands');
const workspace=fileURLToPath(new URL('../../../',import.meta.url));

test('composition registers each historical command exactly once through the CLI port',()=>{
    const root=memoryCommand('laoban');
    registerCommands(memoryCli,root,{});
    const admin=root.children.find(c=>c.name==='admin');
    for(const name of ['status','profile','metrics','sessions']){
        assert.equal(admin.children.filter(c=>c.name===name).length,1,name);
    }
});

test('make filters history changes to history and its application consumer; unrelated work excludes history',async()=>{
    const plan=async path=>{
        const result=await runCli(workspace,['check','--make','--dry-run','--json'],{
            changes:async()=>({kind:'paths',baseline:'working-tree',paths:[path]})
        });
        assert.equal(result.status,0,result.stderr);
        return JSON.parse(result.stdout);
    };
    const history=await plan('modules/commands/history/src/history-command.ts');
    assert.deepEqual(history.impact.changed,['@laoban/command-history']);
    assert.deepEqual(history.impact.affected,['@laoban/cli','@laoban/command-history']);
    for(const node of history.nodes.filter(n=>/pnpm .*run (build|test)/.test(n.action.command))){
        assert.match(node.action.command,/--filter "\.\/modules\/commands\/history"/);
        assert.match(node.action.command,/--filter "\.\/modules\/cli"/);
        assert.doesNotMatch(node.action.command,/--filter "\.\/modules\/commands\/support"/);
        assert.doesNotMatch(node.action.command,/--filter "\.\/modules\/capabilities\/zip"/);
    }
    assert.equal(history.nodes.filter(n=>/pnpm .*run (build|test)/.test(n.action.command)).length,2);
    const zip=await plan('modules/capabilities/zip/src/index.ts');
    assert.ok(zip.impact.affected.includes('@laoban/zip'));
    assert.ok(zip.impact.affected.includes('@laoban/cli'));
    assert.ok(!zip.impact.affected.includes('@laoban/command-history'));
    assert.ok(!zip.impact.affected.includes('@laoban/command-support'));
    const session=await plan('modules/capabilities/session/src/session.ts');
    assert.ok(session.impact.affected.includes('@laoban/command-history'));
    assert.ok(session.impact.affected.includes('@laoban/cli'));
    assert.ok(!session.impact.affected.includes('@laoban/command-support'));
});

test('shared command support runtime and test dependencies stay at the CLI foundation',()=>{
    const pkg=require('../../commands/support/package.json');
    assert.deepEqual(Object.keys(pkg.dependencies).sort(),['@laoban/errors','@laoban/observability']);
    assert.deepEqual(Object.keys(pkg.devDependencies),['@laoban/cli-commander']);
    const history=require('../../commands/history/package.json');
    assert.ok(!Object.hasOwn(history.dependencies,'@laoban/cli'));
    assert.ok(!Object.hasOwn(history.devDependencies,'@laoban/cli'));
});
