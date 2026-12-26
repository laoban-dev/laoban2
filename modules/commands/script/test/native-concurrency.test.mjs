import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm,readFile,cp,stat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {createRequire} from 'node:module';
import {runCli} from '../test-support/cli-fixture.mjs';
const require=createRequire(import.meta.url);
const cli=fileURLToPath(new URL('../test-support/entry.cjs',import.meta.url));
const workspace=fileURLToPath(new URL('../../../../',import.meta.url));

test('machine settings render native pnpm commands and bound real Node test processes',async t=>{
    const root=await mkdtemp(join(tmpdir(),'laoban-concurrency-'));t.after(()=>rm(root,{recursive:true,force:true}));
    const local=join(root,'.laoban');await mkdir(local);
    for(const name of ['common','typescript','node-test','jest'])await cp(join(workspace,'.laoban','bundles',name+'.yaml'),join(local,name+'.yaml'));
    await writeFile(join(local,'laoban.yaml'),JSON.stringify({name:'concurrency',parents:['common','typescript','node-test','jest'],properties:{testRunner:'node'}}));
    await writeFile(join(root,'package.json'),JSON.stringify({name:'concurrency',private:true}));
    await writeFile(join(root,'pnpm-workspace.yaml'),'packages:\n  - modules/*\n');
    for(const name of ['a','b']){
        const dir=join(root,'modules',name);await mkdir(dir,{recursive:true});
        await writeFile(join(dir,'module.laoban.yaml'),JSON.stringify({name,language:'typescript'}));
        await writeFile(join(dir,'package.json'),JSON.stringify({name,private:true,scripts:{test:'node --test'}}));
        // Every file claims the same workspace marker; overlapping package or file
        // execution fails. The marker is held until the asynchronous test finishes.
        for(const suffix of ['one','two'])await writeFile(join(dir,suffix+'.test.mjs'),`import {test} from 'node:test';
import {open,unlink} from 'node:fs/promises';
import {setTimeout} from 'node:timers/promises';
test('exclusive',async()=>{const lock='../../active';const h=await open(lock,'wx');try{await setTimeout(150);}finally{await h.close();await unlink(lock);}});`);
    }
    const env={...process.env,TS_NODE_PROJECT:join(workspace,'tsconfig.json')};delete env.NODE_TEST_CONTEXT;
    const run=(...args)=>spawnSync(process.execPath,['--conditions=development','--require',require.resolve('ts-node/register/transpile-only'),cli,...args],{cwd:root,env,encoding:'utf8',timeout:30000});
    const plan=async(...args)=>{const result=await runCli(root,['check','--build','--dry-run','--json',...args]);assert.equal(result.status,0,result.stderr);return JSON.parse(result.stdout).nodes.map(n=>n.action.command);};
    // Compile and test share one environment initialisation, even with a module filter.
    assert.deepEqual(await plan(),['pnpm install','pnpm -r run build','rmFile(.node-test-state.json)','rmFile(.node-test-state.json)','pnpm -r --if-present run test --test-rerun-failures=".node-test-state.json"','pnpm laoban admin metrics --script test --session current']);
    await writeFile(join(local,'config.yaml'),'localWorkers: 20\npnpmWorkspaceConcurrency: 1\nnodeTestConcurrency: 1\n');
    assert.deepEqual(await plan(),['pnpm install','pnpm --workspace-concurrency=1 -r run build','rmFile(.node-test-state.json)','rmFile(.node-test-state.json)','pnpm --workspace-concurrency=1 -r --if-present run test --test-concurrency=1 --test-rerun-failures=".node-test-state.json"','pnpm laoban admin metrics --script test --session current']);
    assert.deepEqual(await plan('-m','^a$'),['pnpm install','pnpm --workspace-concurrency=1 --filter "./modules/a" --fail-if-no-match -r run build','rmFile(.node-test-state.json)','pnpm --workspace-concurrency=1 --filter "./modules/a" --fail-if-no-match -r --if-present run test --test-concurrency=1 --test-rerun-failures=".node-test-state.json"','pnpm laoban admin metrics --script test --session current']);
    const result=run('test','--build','--debug','--focus','scripts','--show-command');assert.equal(result.status,0,result.stderr||result.stdout);
    assert.match(result.stdout,/pnpm workspace concurrency: 1/);
    assert.match(result.stdout,/Node test concurrency: 1/);
    assert.match(result.stdout,/--test-concurrency=1/);
    await assert.rejects(stat(join(root,'active')),{code:'ENOENT'});
    await writeFile(join(local,'config.yaml'),'nodeTestConcurrency: 0\n');
    const invalid=await runCli(root,['test','--build','--dry-run']);assert.notEqual(invalid.status,0);assert.match(invalid.stderr,/nodeTestConcurrency/);
});
