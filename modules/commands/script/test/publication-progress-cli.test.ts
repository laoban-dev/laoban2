import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';

const {runCli,sourcePreload,cli}=require('../test-support/cli-fixture.mjs') as {
    runCli:(root:string,args:string[])=>Promise<{status:number;stdout:string;stderr:string}>;
    sourcePreload:string[];cli:string
};

test('publication reports configured phase names, nested elapsed times and outcomes without restoring quiet noise',async t=>{
    const root=await mkdtemp(join(tmpdir(),'laoban-publication-progress-'));
    t.after(()=>rm(root,{recursive:true,force:true}));
    await mkdir(join(root,'.laoban'));
    for(const name of ['a','b']){
        await mkdir(join(root,name));
        await writeFile(join(root,name,'module.laoban.yaml'),JSON.stringify({name}));
    }
    const nested='global:'+ [process.execPath,...sourcePreload,cli,'preparePublish','--build'].map(s=>'"'+s+'"').join(' ');
    const scripts={
        publish:{description:'Publish',script:[
            {name:'Check Git state',command:'global:node preflight.cjs',singleton:true,quiet:true},
            {name:'Prepare release',command:nested,singleton:true},
            {name:'Upload packages',command:'file:mkDir(uploaded)'}
        ]},
        preparePublish:{description:'Prepare',script:[
            {name:'Prepare package artifacts',command:'file:mkDir(prepared)',quiet:true}
        ]}
    };
    await writeFile(join(root,'.laoban','laoban.yaml'),JSON.stringify({name:'fixture',scripts}));
    await writeFile(join(root,'preflight.cjs'),"console.log('PREFLIGHT_NOISE')");
    const result=await runCli(root,['publish','--build']);
    assert.equal(result.status,0,result.stderr);
    assert.match(result.stdout,/^Session: .* — publish fixture \(4 command\(s\)\)$/m);
    const patterns=[
        /Check Git state…\n/,/Check Git state: \d+\.\d{2}s \(1 passed\)/,
        /Prepare release…\n/,/Prepare package artifacts… \(2 commands\)\n/,
        /Prepare package artifacts: \d+\.\d{2}s \(2 passed\)/,
        /preparePublish elapsed: \d+\.\d{2}s/,/Prepare release: \d+\.\d{2}s \(1 passed\)/,
        /Upload packages… \(2 commands\)\n/,/Upload packages: \d+\.\d{2}s \(2 passed\)/,
        /publish elapsed: \d+\.\d{2}s \(4 passed\)/,/^publish PASSED$/m
    ];
    let remaining=result.stdout;
    for(const pattern of patterns){
        const match=pattern.exec(remaining);
        assert.ok(match,result.stdout);
        remaining=remaining.slice(match.index+match[0].length);
    }
    assert.doesNotMatch(result.stdout,/PREFLIGHT_NOISE|preparePublish PASSED/);
    const verbose=await runCli(root,['publish','--build','--verbose']);
    assert.equal(verbose.status,0,verbose.stderr);
    assert.match(verbose.stdout,/PREFLIGHT_NOISE/);
    assert.doesNotMatch(verbose.stdout,/publish elapsed:|Check Git state…/);
    const dry=await runCli(root,['publish','--build','--dry-run','--json']);
    assert.equal(dry.status,0,dry.stderr);
    const plan=JSON.parse(dry.stdout) as {nodes:{stepName?:string}[]};
    assert.equal(plan.nodes.filter(n=>n.stepName==='Upload packages').length,2);
    assert.doesNotMatch(dry.stdout,/publish elapsed:/);
    await writeFile(join(root,'preflight.cjs'),"console.error('PREFLIGHT_CAUSE');process.exit(7)");
    const failed=await runCli(root,['publish','--build']);
    assert.equal(failed.status,1);
    assert.match(failed.stdout,/Check Git state: \d+\.\d{2}s \(0 passed, 1 failed\)/);
    assert.match(failed.stdout,/PREFLIGHT_CAUSE/);
    assert.match(failed.stdout,/publish elapsed: \d+\.\d{2}s \(0 passed, 1 failed, 3 blocked\)/);
    assert.doesNotMatch(failed.stdout,/Prepare release…|Upload packages…|publish PASSED/);
});
