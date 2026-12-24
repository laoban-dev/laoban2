import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {runCli} from '../test-support/cli-fixture.mjs';

test('native in-process CLI fixture isolates working directory, options, output and failures',async t=>{
    const root=await mkdtemp(join(tmpdir(),'laoban-cli-fixture-'));
    t.after(()=>rm(root,{recursive:true,force:true}));
    const dirs=['first','second'].map(name=>join(root,name));
    for(const [i,directory] of dirs.entries()){
        await mkdir(join(directory,'.laoban'),{recursive:true});
        await writeFile(join(directory,'module.laoban.yaml'),JSON.stringify({name:'module-'+i}));
        await writeFile(join(directory,'.laoban','laoban.yaml'),JSON.stringify({name:'project-'+i,scripts:{probe:{description:'probe',script:'global:echo '+i}}}));
    }
    const cwd=process.cwd(), exitCode=process.exitCode;
    const [first,second,bad]=await Promise.all([
        runCli(dirs[0],['probe','--dry-run','--json']),
        runCli(dirs[1],['probe','--dry-run','--json']),
        runCli(dirs[0],['zip','--typo'])
    ]);
    for(const [i,result] of [first,second].entries()){
        assert.equal(result.status,0,result.stderr);
        assert.equal(result.stderr,'');
        const plan=JSON.parse(result.stdout);
        assert.equal(plan.nodes[0].action.command,'echo '+i);
    }
    assert.notEqual(bad.status,0);
    assert.equal(bad.stdout,'');
    assert.match(bad.stderr,/--typo/);
    assert.equal(process.cwd(),cwd);
    assert.equal(process.exitCode,exitCode);
    const next=await runCli(dirs[0],['probe','--dry-run']);
    assert.equal(next.status,0,next.stderr);
    assert.match(next.stdout,/echo 0/);
    assert.doesNotMatch(next.stdout,/^\{/);
});
