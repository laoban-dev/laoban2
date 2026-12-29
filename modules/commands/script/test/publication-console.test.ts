import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,readdir,rm} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {spawnSync} from 'node:child_process';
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
    await writeFile(join(root,'.laoban','version.yaml'),'version: 1.2.3\nalpha: 0\nbeta: 0\nrc: 0\n');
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
    assert.doesNotMatch(result.stdout,/Failure report:|Copy failure report:|Next steps:/);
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
    const preflightReport=failed.stdout.match(/^Failure report: (.+)$/m)?.[1]?.trim();
    assert.ok(preflightReport,failed.stdout);
    const markdown=await readFile(preflightReport,'utf8');
    assert.match(markdown,/# Laoban publish failure/);
    assert.match(markdown,/PREFLIGHT_CAUSE/);
    assert.match(markdown,/Exit code 7/);
    assert.match(markdown,/command\(s\) blocked by failed prerequisites/);
    assert.match(markdown,/laoban verifyPublish --version 1[.]2[.]3/);
    assert.match(failed.stdout,/Copy failure report: laoban admin log --failure --session /);
    assert.equal(failed.stdout.match(/Full logs \(from /g)?.length,1);
    await writeFile(join(root,'preflight.cjs'),"console.log('PREFLIGHT_PLAN')");
    await writeFile(join(root,'validation.cjs'),"console.error('CHECK_CAUSE');process.exit(8)");
    const nestedFailure=await runCli(root,['publish']);
    assert.equal(nestedFailure.status,1);
    const consoleText=nestedFailure.stdout+nestedFailure.stderr;
    assert.match(consoleText,/Check FAILED/);
    assert.match(consoleText,/preparePublish stopped at/);
    assert.match(consoleText,/publish FAILED/);
    assert.equal(consoleText.match(/Full logs \(from /g)?.length,1);
    assert.equal(consoleText.match(/Copy failure report: /g)?.length,1);
    assert.equal(consoleText.match(/^Next steps:/gm)?.length,1);
    assert.doesNotMatch(consoleText,/PREFLIGHT_PLAN|UPLOAD_RAN|publish PASSED/);
    const report=consoleText.match(/^Failure report: (.+)$/m)?.[1]?.trim();
    assert.ok(report,consoleText);
    assert.match(await readFile(report,'utf8'),/CHECK_CAUSE/);
    const sessions=await readdir(join(root,'.laoban','sessions'));
    assert.equal(sessions.length,2);
    const session=sessions.find(id=>consoleText.includes('laoban admin log --failure --session '+id+' --clip'));
    assert.ok(session);
    const replay=spawnSync(process.execPath,[...sourcePreload,resolve(__dirname,'../../../cli/src/index.ts'),'log','--failure','--session',session],{cwd:root,encoding:'utf8',timeout:60000});
    assert.equal(replay.status,0,replay.stderr);
    assert.match(replay.stdout,/# Laoban publish failure/);
    assert.match(replay.stdout,/# Laoban preparePublish failure/);
    assert.match(replay.stdout,/# Laoban check failure/);
    assert.match(replay.stdout,/CHECK_CAUSE/);
    assert.doesNotMatch(replay.stdout,/PREFLIGHT_PLAN/);
});

test('failed upload retains exact command evidence and a read-only recovery path, without claiming rollback',async t=>{
    const root=await fixture(t);
    await writeFile(join(root,'upload.cjs'),"require('node:fs').writeFileSync('uploaded','partial');console.error('UPLOAD_CAUSE');process.exit(9)");
    const failed=await runCli(root,['publish']);
    assert.equal(failed.status,1,failed.stderr);
    assert.equal(await readFile(join(root,'uploaded'),'utf8'),'partial');
    const report=failed.stdout.match(/^Failure report: (.+)$/m)?.[1]?.trim();
    assert.ok(report,failed.stdout);
    const markdown=await readFile(report,'utf8');
    assert.match(markdown,/UPLOAD_CAUSE/);
    assert.match(markdown,/Exit code 9/);
    assert.match(markdown,/git status --short/);
    assert.match(markdown,/laoban verifyPublish --version 1[.]2[.]3/);
    assert.match(markdown,/Do not repeat publish or upload commands/);
    assert.equal(failed.stdout.match(/^Next steps:/gm)?.length,1);
    assert.match(failed.stdout,/git status --short/);
    assert.match(failed.stdout,/laoban verifyPublish --version 1[.]2[.]3/);
    assert.match(failed.stdout,/Custom or incomplete release plan/);
    assert.doesNotMatch(failed.stdout,/laoban (publishPackages|tagRelease) --build --session/);
    const hint=markdown.match(/Inspect: laoban admin log --session ([^ ]+) --path "([^"]+)"/);
    assert.ok(hint&&hint[1]&&hint[2],markdown);
    const replay=spawnSync(process.execPath,[...sourcePreload,resolve(__dirname,'../../../cli/src/index.ts'),'log','--session',hint[1],'--path',hint[2]],{cwd:root,encoding:'utf8',timeout:60000});
    assert.equal(replay.status,0,replay.stderr);
    assert.match(replay.stdout,/UPLOAD_CAUSE/);
    assert.doesNotMatch(replay.stdout,/PREFLIGHT_PLAN|VALIDATION_RAW/);
});

test('publication planning errors have a report but dry runs never write one',async t=>{
    const root=await fixture(t);
    const failed=await runCli(root,['publish','--workers','invalid']);
    assert.equal(failed.status,1);
    const report=failed.stdout.match(/^Failure report: (.+)$/m)?.[1]?.trim();
    assert.ok(report,failed.stdout+failed.stderr);
    assert.match(await readFile(report,'utf8'),/Publish error/);
    assert.doesNotMatch(failed.stdout,/Full logs \(from /);
    assert.match(failed.stdout,/No release commands were started/);
    assert.doesNotMatch(failed.stdout,/verifyPublish --version/);
    assert.doesNotMatch(await readFile(report,'utf8'),/laoban verifyPublish --version/);
    const preview=await runCli(root,['publish','--dry-run','--workers','invalid']);
    assert.equal(preview.status,1);
    assert.doesNotMatch(preview.stdout,/Failure report:/);
    assert.equal((await readdir(join(root,'.laoban','sessions'))).length,1);
});

test('known release shows the guarded next command directly in the terminal after upload or tag failure',async t=>{
    const root=await fixture(t);
    const phase=(name:string)=>({command:'global:node phase.cjs '+name+' --build',singleton:true});
    const scripts={
        publish:{description:'Publish',script:[
            {command:'script:releasePreflight'},phase('preparePublish'),{command:'script:commitRelease'},
            phase('publishPackages'),{command:'script:tagRelease'},phase('cleanupRelease')
        ]},
        releasePreflight:{description:'Preflight',script:phase('releasePreflight')},
        commitRelease:{description:'Commit',script:phase('commitRelease')},
        tagRelease:{description:'Tag',script:phase('tagRelease')}
    };
    await writeFile(join(root,'.laoban','laoban.yaml'),JSON.stringify({name:'fixture',scripts}));
    await writeFile(join(root,'phase.cjs'),"if(require('node:fs').readFileSync('fail-phase','utf8')===process.argv[2])process.exit(7)");
    for(const [failing,retry] of [['publishPackages','publishPackages'],['tagRelease','tagRelease']] as const){
        await writeFile(join(root,'fail-phase'),failing);
        const result=await runCli(root,['publish','--build']);
        assert.equal(result.status,1,result.stdout+result.stderr);
        const session=result.stdout.match(/^Session: (\S+) — publish /m)?.[1];
        assert.ok(session,result.stdout);
        assert.equal(result.stdout.match(/^Next steps:/gm)?.length,1);
        assert.ok(result.stdout.includes('laoban '+retry+' --build --session '+session),result.stdout);
        assert.match(result.stdout,/laoban verifyPublish --version 1[.]2[.]3/);
        assert.doesNotMatch(result.stdout,/Custom or incomplete release plan/);
        if(failing==='tagRelease')assert.doesNotMatch(result.stdout,/laoban publishPackages --build --session/);
    }
});
