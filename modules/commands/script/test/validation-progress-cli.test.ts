import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
const {runCli}=require('../test-support/cli-fixture.mjs') as {
    runCli:(root:string,args:string[])=>Promise<{status:number;stdout:string;stderr:string}>
};

test('compact check, compile and test print live phase timings; verbose and planning output stay unchanged',async t=>{
    const root=await mkdtemp(join(tmpdir(),'laoban-progress-'));
    t.after(()=>rm(root,{recursive:true,force:true}));
    await mkdir(join(root,'.laoban'));
    await mkdir(join(root,'a'));
    await writeFile(join(root,'a','module.laoban.yaml'),JSON.stringify({name:'a'}));
    const scripts={
        compile:{description:'Compile',script:'file:mkDir(compiled)'},
        test:{description:'Test',script:['file:mkDir(tested)','file:mkDir(checked)']},
        check:{description:'Check',script:['script:compile','script:test']}
    };
    await writeFile(join(root,'.laoban','laoban.yaml'),JSON.stringify({name:'fixture',scripts}));
    for(const name of ['check','compile','test']){
        const result=await runCli(root,[name,'--build']);
        assert.equal(result.status,0,result.stderr);
        const lines=result.stdout.split('\n');
        const phase=name==='check'?'compile':name==='test'?'test (step 1)':name;
        const timing=lines.find(line=>line.includes(' '+phase+'… '));
        assert.ok(timing,result.stdout);
        assert.match(timing,/^\s+\d+\.\d{2}s .*… \d+\.\d{2}s$/);
        assert.ok(!lines.some(line=>line.includes(' '+phase+': ')),result.stdout);
        assert.match(result.stdout,/^Execution elapsed: \d+\.\d{2}s$/m);
        assert.match(result.stdout,/PASSED/);
    }
    const show=await runCli(root,['check','--build','--show-command']);
    assert.equal(show.status,0,show.stderr);
    assert.match(show.stdout,/^\s+\d+\.\d{2}s compile…$/m);
    assert.match(show.stdout,/^\s+\d+\.\d{2}s compile: \d+\.\d{2}s$/m);
    const verbose=await runCli(root,['check','--build','--verbose']);
    assert.equal(verbose.status,0,verbose.stderr);
    assert.doesNotMatch(verbose.stdout,/Execution elapsed:|compile…/);
    const dry=await runCli(root,['check','--build','--dry-run','--json']);
    assert.equal(dry.status,0,dry.stderr);
    assert.ok(JSON.parse(dry.stdout).nodes.length);
    assert.doesNotMatch(dry.stdout,/Execution elapsed:/);
});
