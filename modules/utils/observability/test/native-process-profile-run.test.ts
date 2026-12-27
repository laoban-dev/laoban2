import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';

test('opt-in preload combines separate test process profiles even on failure; ordinary runs do not profile',async t=>{
    const root=await mkdtemp(join(tmpdir(),'laoban-process-profile-test-'));
    t.after(()=>rm(root,{recursive:true,force:true}));
    const first=join(root,'first.test.cjs'),second=join(root,'second.test.mjs');
    const stages=resolve(__dirname,'../../../../.laoban/tools/test-stage-profile.ts');
    await writeFile(first,"const {test}=require('node:test'); const {execFileSync}=require('node:child_process'); const {testStages}=require("+JSON.stringify(stages)+"); test('sync',t=>{const stage=testStages();t.after(()=>stage());stage('successful-command');execFileSync('git',['--version']);stage();});");
    await writeFile(second,"import {test} from 'node:test'; import {execFile} from 'node:child_process'; import {promisify} from 'node:util'; import {createRequire} from 'node:module'; const {testStages}=createRequire(import.meta.url)("+JSON.stringify(stages)+"); test('async',async t=>{const stage=testStages();t.after(()=>stage());stage('failed-command');await promisify(execFile)('git',['--version']);throw Error('intentional failure')});");
    const preload=resolve(__dirname,'../../../../.laoban/tools/profile-test-processes.ts');
    const run=(args:readonly string[])=>spawnSync(process.execPath,['--require',require.resolve('ts-node/register/transpile-only'),'--test','--test-concurrency=2','--test-reporter=spec',...args,first,second],{
        cwd:root,encoding:'utf8',timeout:30000,env:{...process.env,LAOBAN_TEST_PROCESS_PROFILE_DIRECTORY:undefined,NODE_TEST_CONTEXT:undefined,TS_NODE_PROJECT:resolve(__dirname,'../../../../tsconfig.json')}
    });
    const profiled=run(['--require',preload]);
    assert.equal(profiled.status,1,profiled.stderr+profiled.stdout);
    assert.match(profiled.stdout,/Native test process profile — .*2 test process profile\(s\)/,profiled.stderr);
    assert.match(profiled.stdout,/git.other\s+2\s+/);
    assert.match(profiled.stdout,/first.test.cjs\s+[\d.]+\s+1\s+/);
    assert.match(profiled.stdout,/second.test.mjs\s+[\d.]+\s+1\s+/);
    assert.match(profiled.stdout,/intentional failure/);
    assert.match(profiled.stdout,/Git: 2 calls, [\d.]+ms cumulative; other: 0 calls, 0.00ms cumulative/);
    assert.match(profiled.stdout,/Test stages: first.test.cjs[^\n]*\n[^]*successful-command\s+1\s+/);
    assert.match(profiled.stdout,/Test stages: second.test.mjs[^\n]*\n[^]*failed-command\s+1\s+/);
    assert.doesNotMatch(profiled.stderr,/profiling incomplete/);
    const ordinary=run([]);
    assert.equal(ordinary.status,1,ordinary.stderr+ordinary.stdout);
    assert.doesNotMatch(ordinary.stdout+ordinary.stderr,/Native test process profile|Test stages:/);
});
