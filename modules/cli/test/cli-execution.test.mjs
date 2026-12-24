import { test } from "node:test";
import assert from "node:assert/strict";
import {mkdtemp, writeFile, mkdir, readFile, rm, cp} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join, basename} from 'node:path';
import {runCli,runCliProcess} from '../test-support/cli-fixture.mjs';

test('configured invocation, ad-hoc execution, selection, composed dry run and failure policy',async t=>{
    const root=await mkdtemp(join(tmpdir(),'laoban-scripts-'));t.after(()=>rm(root,{recursive:true,force:true}));
    await mkdir(join(root,'.laoban'));
    await writeFile(join(root,'.laoban','laoban.yaml'),`name: sample
scripts:
  prepare:
    description: Create output
    script: file:mkDir(out)
  check:
    description: Compose work
    script:
      - script:prepare
      - command: echo \${moduleName}
      - command: file:mkDir(never)
        guard: false
  hard:
    description: Hard failure
    script:
      - shell:exit 7
      - file:mkDir(blocked)
  soft:
    description: Soft failure
    script:
      - command: shell:exit 8
        stopOnError: false
      - file:mkDir(continued)
  arg:
    description: Argument substitution
    script: echo \${args0}
`);
    for(const name of ['a','b']){
        await mkdir(join(root,name));await writeFile(join(root,name,'module.laoban.yaml'),'name: '+name+'\n');
    }
    const run=(...args)=>runCli(root,args);
    const dry=await run('check','--dry-run','--json');assert.equal(dry.status,0,dry.stderr);
    const plan=JSON.parse(dry.stdout);assert.equal(plan.nodes.length,4);assert.equal(plan.skipped.length,2);
    const {stat}=await import('node:fs/promises');
    await assert.rejects(stat(join(root,'a','out')));
    const executed=runCliProcess(root,['check']);assert.equal(executed.status,0,executed.stderr);
    assert.match(executed.stdout,/a/);assert.match(executed.stdout,/b/);
    assert.equal((await stat(join(root,'a','out'))).isDirectory(),true);
    await assert.rejects(stat(join(root,'a','never')));
    const local=await run('script','arg','hello','--directory',join(root,'a'));
    assert.equal(local.status,0,local.stderr);assert.equal(local.stdout.trim(),'hello');
    const both=await run('arg','hello','--directory',join(root,'a'),'--all');
    assert.equal(both.status,0,both.stderr);assert.deepEqual(both.stdout.trim().split(/\r?\n/),['hello','hello']);
    const adhoc=await run('run','file:pwd','-m','^b$');assert.equal(adhoc.status,0,adhoc.stderr);assert.ok(adhoc.stdout.trim().endsWith('/b')||adhoc.stdout.trim().endsWith('\\b'));
    const hard=runCliProcess(root,['hard']);assert.notEqual(hard.status,0);assert.match(hard.stderr,/exit code 7/);assert.match(hard.stderr,/blocked/);
    await assert.rejects(stat(join(root,'a','blocked')));
    const soft=await run('soft');assert.notEqual(soft.status,0);assert.match(soft.stderr,/exit code 8/);
    assert.equal((await stat(join(root,'b','continued'))).isDirectory(),true);
    const missing=await run('missing');assert.notEqual(missing.status,0);assert.match(missing.stderr,/not defined/);
});
