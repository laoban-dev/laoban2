import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,readdir,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';

const {runCli,sourcePreload,cli}=require('../test-support/cli-fixture.mjs') as {
    runCli:(root:string,args:string[])=>Promise<{status:number;stdout:string;stderr:string}>;
    sourcePreload:string[];cli:string
};
const nested=(name:string)=>'global:'+ [process.execPath,...sourcePreload,cli,name].map(s=>'"'+s+'"').join(' ');
async function fixture(t:import('node:test').TestContext){
    const root=await mkdtemp(join(tmpdir(),'laoban-publish-console-'));
    t.after(()=>rm(root,{recursive:true,force:true}));
    await mkdir(join(root,'.laoban'));
    await mkdir(join(root,'a'));
    await writeFile(join(root,'a','module.laoban.yaml'),JSON.stringify({name:'a'}));
    const scripts={
        publish:{description:'Publish',script:[
            {command:'script:releasePreflight'}, {command:nested('preparePublish'),singleton:true},
            'global:node upload.cjs'
        ]},
        releasePreflight:{description:'Preflight',quiet:true,script:[
            {command:'global:node preflight.cjs',singleton:true},
            {command:'global:node preflight.cjs'}
        ]},
        preparePublish:{description:'Preparation',script:[{command:nested('check'),singleton:true}]},
        check:{description:'Check',script:'global:node validation.cjs'},
        ordinary:{description:'Ordinary',quiet:true,script:{command:'global:node preflight.cjs',quiet:false}}
    };
    await writeFile(join(root,'.laoban','laoban.yaml'),JSON.stringify({name:'fixture',scripts}));
    await writeFile(join(root,'preflight.cjs'),"console.log('PREFLIGHT_PLAN');console.error('PREFLIGHT_WARNING')");
    await writeFile(join(root,'validation.cjs'),"console.log('VALIDATION_RAW')");
    await writeFile(join(root,'upload.cjs'),"console.log('UPLOAD_RAN')");
    return root;
}
test('publication hides successful preflight noise, preserves logs, shows validation and one root outcome',async t=>{
    const root=await fixture(t);
    const result=await runCli(root,['publish']);
    assert.equal(result.status,0,result.stderr);
    assert.doesNotMatch(result.stdout+result.stderr,/PREFLIGHT_PLAN|PREFLIGHT_WARNING|VALIDATION_RAW|preparePublish PASSED/);
    assert.match(result.stdout,/Check PASSED/);
    assert.match(result.stdout,/UPLOAD_RAN/);
    assert.match(result.stdout,/^publish PASSED$/m);
    const logs=await readFile(join(root,'.log'),'utf8');
    assert.match(logs,/PREFLIGHT_PLAN/);assert.match(logs,/PREFLIGHT_WARNING/);
    assert.match(logs,/VALIDATION_RAW/);
    const ordinary=await runCli(root,['ordinary']);
    assert.equal(ordinary.status,0);
    assert.match(ordinary.stdout,/PREFLIGHT_PLAN/);
    const verbose=await runCli(root,['publish','--verbose']);
    assert.equal(verbose.status,0,verbose.stderr);
    assert.match(verbose.stdout,/PREFLIGHT_PLAN/);
    assert.match(verbose.stdout,/VALIDATION_RAW/);
    assert.doesNotMatch(verbose.stdout,/Check PASSED/);
    const dry=await runCli(root,['publish','--dry-run','--json']);
    assert.equal(dry.status,0,dry.stderr);
    const plan=JSON.parse(dry.stdout) as {nodes:{action:{quiet?:boolean}}[]};
    assert.equal(plan.nodes.filter(n=>n.action.quiet).length,2);
});
test('quiet preflight failures are visible and stop the release; nested check failure has one log hint',async t=>{
    const root=await fixture(t);
    await writeFile(join(root,'preflight.cjs'),"console.error('PREFLIGHT_CAUSE');process.exit(7)");
    const failed=await runCli(root,['publish']);
    assert.equal(failed.status,1);
    assert.match(failed.stdout,/PREFLIGHT_CAUSE/);
    assert.match(failed.stderr,/publish FAILED: releasePreflight .*exit code 7/);
    assert.doesNotMatch(failed.stdout,/UPLOAD_RAN/);
    await writeFile(join(root,'preflight.cjs'),"console.log('PREFLIGHT_PLAN')");
    await writeFile(join(root,'validation.cjs'),"console.error('CHECK_CAUSE');process.exit(8)");
    const nestedFailure=await runCli(root,['publish']);
    assert.equal(nestedFailure.status,1);
    const consoleText=nestedFailure.stdout+nestedFailure.stderr;
    assert.match(consoleText,/Check FAILED/);
    assert.match(consoleText,/preparePublish stopped at/);
    assert.match(consoleText,/publish FAILED/);
    assert.equal(consoleText.match(/Full logs \(from /g)?.length,1);
    assert.doesNotMatch(consoleText,/PREFLIGHT_PLAN|UPLOAD_RAN|publish PASSED/);
    const report=consoleText.match(/^Failure report: (.+)$/m)?.[1]?.trim();
    assert.ok(report,consoleText);
    assert.match(await readFile(report,'utf8'),/CHECK_CAUSE/);
    const sessions=await readdir(join(root,'.laoban','sessions'));
    assert.equal(sessions.length,2);
});
