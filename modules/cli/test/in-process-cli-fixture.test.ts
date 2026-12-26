import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {isDocumentObject} from '@laoban/config-discovery';
import {runCli,runCliProcess} from '../test-support/cli-fixture';

test('native in-process CLI fixture isolates working directory, options, output and failures',async t=>{
    const root=await mkdtemp(join(tmpdir(),'laoban-cli-fixture-'));
    t.after(()=>rm(root,{recursive:true,force:true}));
    const dirs=[join(root,'first'),join(root,'second')] as const;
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
        const plan:unknown=JSON.parse(result.stdout);
        assert.ok(isDocumentObject(plan) && Array.isArray(plan.nodes));
        const node:unknown=plan.nodes[0];
        assert.ok(isDocumentObject(node) && isDocumentObject(node.action));
        assert.equal(node.action.command,'echo '+i);
    }
    assert.equal(bad.status,1);
    assert.equal(bad.stdout,'');
    assert.equal(bad.stderr,"error: unknown option '--typo'\n");
    assert.equal(process.cwd(),cwd);
    assert.equal(process.exitCode,exitCode);
    const next=await runCli(dirs[0],['probe','--dry-run']);
    assert.equal(next.status,0,next.stderr);
    assert.equal(next.stdout,'.> echo 0\n');
    assert.equal(next.stderr,'');
    const child=runCliProcess(dirs[0],['probe','--dry-run']);
    assert.equal(child.status,next.status,child.stderr);
    assert.equal(child.stdout,next.stdout);
    assert.equal(child.stderr,next.stderr);
});
