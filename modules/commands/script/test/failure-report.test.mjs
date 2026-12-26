import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,readdir,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {runCli} from '../test-support/cli-fixture.mjs';
import {createRequire} from 'node:module';

const reportPath=r=>r.stdout.match(/^Failure report: (.+)$/m)?.[1]?.trim();
async function fixture(t,script,name='check'){
    const root=await mkdtemp(join(tmpdir(),'laoban-failure-'));t.after(()=>rm(root,{recursive:true,force:true}));
    await mkdir(join(root,'.laoban'));
    await writeFile(join(root,'.laoban','laoban.yaml'),JSON.stringify({name:'sample',scripts:{[name]:{description:name,script}}}));
    for(const m of ['a','b','c']){
        await mkdir(join(root,m));await writeFile(join(root,m,'module.laoban.yaml'),JSON.stringify({name:m}));
    }
    return root;
}
test('failed workspace check has structured errors, missing evidence and no successful logs',async t=>{
    const root=await fixture(t,{command:'global:node producer.cjs',result:[{scope:'modules',file:'result.json',extractor:'jq',extract:'{status: .success, errors: .errors, metrics: .metrics}'}]});
    await writeFile(join(root,'producer.cjs'),"const fs=require('node:fs');console.log('IRRELEVANT_SUCCESS_LOG');fs.writeFileSync('a/result.json',JSON.stringify({success:false,errors:['precise failure'],metrics:{failed:1}}));fs.writeFileSync('b/result.json',JSON.stringify({success:true,errors:[],metrics:{failed:0}}));process.exit(7)");
    const r=await runCli(root,['check','--all']);assert.equal(r.status,1,r.stderr);
    const path=reportPath(r);assert.ok(path,r.stdout+r.stderr);
    const report=await readFile(path,'utf8');
    assert.match(report,/Reported failures/);assert.match(report,/precise failure/);assert.match(report,/failed=1/);
    assert.match(report,/Missing or incomplete evidence \(not test failures\)/);assert.match(report,/c\/result.json/);
    assert.doesNotMatch(report,/IRRELEVANT_SUCCESS_LOG|failed=0|delivered change/);
    assert.doesNotMatch(r.stdout+r.stderr,/IRRELEVANT_SUCCESS_LOG|b\/result.json: passed/);
    assert.match(r.stdout,/Reported failures \(1\):\n  a — check\n  precise failure/);
    assert.match(r.stdout,/Missing or incomplete reports \(not confirmed failures\) \(1\):\n  c\/result.json: report missing/);
    assert.match(r.stdout,/laoban log -p a --session [^\s]+-check/);
    assert.match(r.stderr,/Check FAILED: 0 command\(s\) passed, 1 failed, 0 blocked/);
    assert.match(r.stdout,/Full logs .*laoban log --session/);
    const log=await readFile(join(root,'.log'),'utf8');
    assert.match(log,/IRRELEVANT_SUCCESS_LOG/);assert.match(log,/precise failure/);
    assert.match(log,/b\/result.json: passed/);assert.match(log,/c\/result.json: report missing/);
    const verbose=await runCli(root,['script','check','--verbose','--all']);
    assert.equal(verbose.status,1);assert.ok(reportPath(verbose));assert.match(verbose.stdout,/IRRELEVANT_SUCCESS_LOG/);
    assert.match(verbose.stdout,/c\/result.json: report missing/);assert.match(verbose.stdout,/precise failure/);
    const dry=await runCli(root,['check','--dry-run']);assert.equal(dry.status,0,dry.stderr);assert.equal(reportPath(dry),undefined);
    const success=await runCli(root,['check','--dry-run','--json']);assert.equal(success.status,0,success.stderr);
    assert.equal((await readdir(join(root,'.laoban','sessions'))).length,2);
});
test('unstructured failure tail is bounded; separate checks have separate report files; success leaves none',async t=>{
    const root=await fixture(t,'global:node producer.cjs');
    await writeFile(join(root,'producer.cjs'),"console.log('BEGIN_SHOULD_NOT_APPEAR'+ 'x'.repeat(40000)); console.log('ACTUAL_FAILURE');process.exit(8)");
    const one=await runCli(root,['check']),two=await runCli(root,['check']);
    for(const r of [one,two]){
        assert.equal(r.status,1);const report=await readFile(reportPath(r),'utf8');
        assert.match(report,/Output tail \(unstructured\)/);assert.match(report,/ACTUAL_FAILURE/);assert.match(report,/Exit code 8/);
        assert.doesNotMatch(report,/BEGIN_SHOULD_NOT_APPEAR/);assert.ok(report.length<6000);
        assert.ok((r.stdout+r.stderr).length<1900);assert.match(r.stdout,/Output tail \(unstructured\):[\s\S]*ACTUAL_FAILURE/);assert.doesNotMatch(r.stdout+r.stderr,/BEGIN_SHOULD_NOT_APPEAR/);
    }
    assert.notEqual(reportPath(one),reportPath(two));
    await writeFile(join(root,'producer.cjs'),"console.log('ok')");
    const ok=await runCli(root,['check','--show-command']);assert.equal(ok.status,0,ok.stderr);assert.equal(reportPath(ok),undefined);
    assert.match(ok.stdout,/node producer.cjs/);assert.match(ok.stdout,/Check PASSED/);assert.doesNotMatch(ok.stdout,/^ok$/m);
    const dirs=await readdir(join(root,'.laoban','sessions'));
    assert.equal(dirs.length,3);
    const files=await Promise.all(dirs.map(d=>readdir(join(root,'.laoban','sessions',d))));
    assert.equal(files.filter(f=>f.some(n=>n.endsWith('.md'))).length,2);
});
test('failed check preflight records failure without running commands',async t=>{
    const root=await fixture(t,'file:pwd');
    const r=await runCli(root,['check','--workers','invalid']);
    assert.equal(r.status,1);const path=reportPath(r);assert.ok(path,r.stdout+r.stderr);
    assert.match(await readFile(path,'utf8'),/Check error/);
    const preview=await runCli(root,['check','--workers','invalid','--dry-run']);
    assert.equal(preview.status,1);assert.equal(reportPath(preview),undefined);
});
test('report-only failure fails the check even with a zero exit code and no command failure',async t=>{
    const root=await fixture(t,{command:'global:node producer.cjs',result:[{scope:'modules',file:'result.json',extractor:'jq',extract:'{status: .success, errors: .errors}'}]});
    await writeFile(join(root,'producer.cjs'),"const fs=require('node:fs');for(const m of ['a','b','c'])fs.writeFileSync(m+'/result.json',JSON.stringify({success:m!=='a',errors:m==='a'?['assertion failed']:[]}))");
    const r=await runCli(root,['check','--all']);
    assert.equal(r.status,1);const report=await readFile(reportPath(r),'utf8');
    assert.match(report,/assertion failed/);assert.match(report,/report indicates failure despite successful command/);
    assert.match(r.stdout,/assertion failed/);
    assert.doesNotMatch(report,/## Failed commands/);
    assert.match(r.stderr,/Check FAILED.*recording\/reporting error/);
});
test('failure report is independent of optional session metadata and result settings',async t=>{
    const root=await fixture(t,'shell:exit 9');
    await writeFile(join(root,'.laoban','config.yaml'),JSON.stringify({session:{metadata:false,result:false}}));
    const r=await runCli(root,['check']);
    assert.equal(r.status,1);const path=reportPath(r);assert.ok(path);
    assert.match(await readFile(path,'utf8'),/Exit code 9/);
});

test('large failed check keeps the console bounded, preserves every raw report notification and points at the selected project',async t=>{
    const root=await fixture(t,[{command:'global:node producer.cjs',result:[{scope:'modules',file:'result.json',extractor:'jq',extract:'{status: .success, errors: .errors}'}]},'global:node never.cjs']);
    for(let n=0;n<260;n++){
        const path=join(root,'module-'+n);await mkdir(path);await writeFile(join(path,'module.laoban.yaml'),JSON.stringify({name:'package-'+n}));
    }
    await writeFile(join(root,'producer.cjs'),"const fs=require('node:fs');console.log('PRODUCER OUTPUT');fs.writeFileSync('a/result.json',JSON.stringify({success:false,errors:['ACTUAL CAUSE']}));process.exit(1)");
    const r=await runCli(tmpdir(),['check','--directory',root,'--build']);
    assert.equal(r.status,1);assert.ok(r.stdout.includes(root));assert.ok((r.stdout+r.stderr).length<1500);
    assert.doesNotMatch(r.stdout+r.stderr,/module-259|PRODUCER OUTPUT/);
    assert.match(r.stdout,/ACTUAL CAUSE/);assert.match(r.stdout,/Missing or incomplete reports \(not confirmed failures\) \(262\)/);
    assert.match(r.stdout,/259 additional entries/);
    assert.match(r.stderr,/1 failed, 1 blocked/);
    const report=await readFile(reportPath(r),'utf8');
    assert.match(report,/ACTUAL CAUSE/);assert.match(report,/Missing or incomplete evidence/);assert.match(report,/additional entries omitted/);
    const log=await readFile(join(root,'.log'),'utf8');assert.match(log,/PRODUCER OUTPUT/);assert.match(log,/module-259\/result.json: report missing/);
});

test('write failure falls back to the original detailed command error and log hint',async t=>{
    const root=await fixture(t,'global:node producer.cjs');
    await writeFile(join(root,'producer.cjs'),"console.log('SAVED RAW LOG');process.exit(13)");
    const require=createRequire(import.meta.url);
    const {nativeCommandServices}=require('../test-support/commands.cjs');
    const native=nativeCommandServices(()=>{},()=>{});
    const r=await runCli(root,['check'],{sessionStores:directory=>{
        const store=native.sessionStores(directory);
        return {...store,sessions:{...store.sessions,writeFailureReport:async()=>{throw Error('disk full');}}};
    }});
    assert.equal(r.status,1);assert.equal(reportPath(r),undefined);
    assert.match(r.stderr,/Could not write check failure report: Error: disk full/);
    assert.match(r.stderr,/exit code 13/);assert.match(r.stderr,/Your task failed. To see the logs run/);
    assert.match(await readFile(join(root,'.log'),'utf8'),/SAVED RAW LOG/);
});
test('compact successful check keeps a bounded set of structured warnings visible',async t=>{
    const root=await fixture(t,{command:'global:node producer.cjs',result:[{scope:'modules',file:'result.json',extractor:'jq',extract:'{status: .success, warnings: .warnings}'}]});
    await writeFile(join(root,'producer.cjs'),"const fs=require('node:fs');for(const m of ['a','b','c'])fs.writeFileSync(m+'/result.json',JSON.stringify({success:true,warnings:[m+' first',m+' second',m+' third']}))");
    const r=await runCli(root,['check']);
    assert.equal(r.status,0,r.stderr);assert.match(r.stdout,/Check PASSED/);assert.equal(reportPath(r),undefined);
    assert.equal(r.stdout.match(/^Warning:/gm)?.length,5);assert.match(r.stdout,/4 additional warning\(s\); see session evidence/);
    assert.doesNotMatch(r.stdout,/result.json: passed/);
});


for(const [name,metrics,healthy,failed,summary,successSummary] of [
    ['compile',{compileErrors:2},{compileErrors:0},{compileErrors:2},'Observed compilation (2 report(s)): 1 passed, 1 failed, 2 compiler error(s).','Observed compilation (3 report(s)): 3 passed, 0 failed, 0 compiler error(s).'],
    ['test',{tests:3,passed:1,failed:2},{tests:3,passed:3,failed:0},{tests:3,passed:1,failed:2},'Observed tests (2 report(s)): 4 passed, 2 failed, 6 total.','Observed tests (3 report(s)): 9 passed, 0 failed, 9 total.']
]){
    test(name+' shares compact console, failure evidence, verbose output and successful reporting',async t=>{
        const root=await fixture(t,{command:'global:node producer.cjs',result:[{scope:'modules',file:'result.json',extractor:'jq',extract:'{status: .success, errors: .errors, metrics: .metrics}'}]},name);
        const producer=join(root,'producer.cjs'),label=name[0].toUpperCase()+name.slice(1);
        await writeFile(producer,"const fs=require('node:fs');console.log('RAW PRODUCER LOG');fs.writeFileSync('a/result.json',"+JSON.stringify(JSON.stringify({success:false,errors:['SPECIFIC DIAGNOSTIC'],metrics:failed}))+");fs.writeFileSync('b/result.json',"+JSON.stringify(JSON.stringify({success:true,errors:[],metrics:healthy}))+");process.exit(7)");
        const r=await runCli(root,[name,'--all']);assert.equal(r.status,1,r.stderr);
        const path=reportPath(r);assert.ok(path,r.stdout+r.stderr);
        const report=await readFile(path,'utf8');
        assert.ok(report.startsWith('# Laoban '+name+' failure\n'));
        assert.match(report,new RegExp('Session: .*-'+name+'\n'));
        assert.match(report,new RegExp('Git at '+name+' start:'));
        assert.match(report,/SPECIFIC DIAGNOSTIC/);assert.match(report,/Exit code 7/);
        assert.match(report,/Missing or incomplete evidence/);assert.match(report,/c\/result.json/);
        for(const [key,value] of Object.entries(metrics))assert.ok(report.includes(key+'='+value));
        assert.ok(r.stdout.includes(summary),r.stdout);assert.ok(r.stderr.includes(label+' FAILED'));
        assert.match(r.stdout,/Full logs .*laoban log --session/);
        assert.doesNotMatch(r.stdout+r.stderr,/RAW PRODUCER LOG/);
        assert.match(r.stdout,/SPECIFIC DIAGNOSTIC/);assert.match(r.stdout,/c\/result.json: report missing/);
        assert.ok(r.stdout.includes('laoban '+name+' --build --module "^a$"'));
        const log=await readFile(join(root,'.log'),'utf8');assert.match(log,/RAW PRODUCER LOG/);assert.match(log,/SPECIFIC DIAGNOSTIC/);assert.match(log,/c\/result.json: report missing/);
        const verbose=await runCli(root,['script',name,'--verbose','--all']);assert.equal(verbose.status,1);
        assert.ok(reportPath(verbose));assert.match(verbose.stdout,/RAW PRODUCER LOG/);assert.match(verbose.stdout,/SPECIFIC DIAGNOSTIC/);
        const dry=await runCli(root,[name,'--dry-run','--json']);assert.equal(dry.status,0,dry.stderr);assert.equal(reportPath(dry),undefined);assert.ok(JSON.parse(dry.stdout).nodes.length);
        await writeFile(producer,"const fs=require('node:fs');console.log('RAW SUCCESS LOG');for(const m of ['a','b','c'])fs.writeFileSync(m+'/result.json',"+JSON.stringify(JSON.stringify({success:true,errors:[],metrics:healthy}))+")");
        const ok=await runCli(root,[name,'--all','--show-command']);
        assert.equal(ok.status,0,ok.stderr);assert.equal(reportPath(ok),undefined);assert.ok(ok.stdout.includes(label+' PASSED'));assert.ok(ok.stdout.includes(successSummary),ok.stdout);assert.match(ok.stdout,/node producer.cjs/);assert.doesNotMatch(ok.stdout,/RAW SUCCESS LOG/);
        assert.equal((await readdir(join(root,'.laoban','sessions'))).length,3);
    });
    test(name+' preflight failure and report-only failure have the correct identity',async t=>{
        const root=await fixture(t,{command:'global:node producer.cjs',result:[{scope:'modules',file:'result.json',extractor:'jq',extract:'{status: .success, errors: .errors}'}]},name);
        const label=name[0].toUpperCase()+name.slice(1);
        const preflight=await runCli(root,[name,'--workers','invalid']);assert.equal(preflight.status,1);
        const preflightReport=await readFile(reportPath(preflight),'utf8');assert.ok(preflightReport.startsWith('# Laoban '+name+' failure'));
        assert.ok(preflightReport.includes('## '+label+' error'));assert.match(preflightReport,new RegExp('Session: .*-'+name+'\n'));
        await writeFile(join(root,'producer.cjs'),"const fs=require('node:fs');for(const m of ['a','b','c'])fs.writeFileSync(m+'/result.json',JSON.stringify({success:m!=='a',errors:m==='a'?['report-only failure']:[]}))");
        const r=await runCli(root,[name,'--all']);assert.equal(r.status,1);
        const report=await readFile(reportPath(r),'utf8');assert.match(report,/report-only failure/);assert.doesNotMatch(report,/## Failed commands/);assert.match(r.stderr,new RegExp(label+' FAILED.*recording/reporting error'));
    });
}

test('Jest suite-loading failure retains the cause even when all executed assertions pass',async t=>{
    const require=createRequire(import.meta.url);
    const rootBundle=require('yaml').parse(await readFile(new URL('../../../../.laoban/bundles/jest.yaml',import.meta.url),'utf8'));
    const demoBundle=require('yaml').parse(await readFile(new URL('../../../../demos/typescript/.laoban/bundles/jest.yaml',import.meta.url),'utf8'));
    const extract=rootBundle.variables.testReportQuery;
    assert.equal(demoBundle.variables.testReportQuery,extract);
    const {compileReportExtract}=require('@laoban/script-config');
    const {valueOrThrow}=require('@laoban/errors');
    const adapter=valueOrThrow(compileReportExtract({extractor:'jq',extract}));
    const raw={success:false,startTime:1000,numTotalTests:226,numPassedTests:226,numFailedTests:0,numPendingTests:0,numTodoTests:0,numTotalTestSuites:54,numFailedTestSuites:1,numRuntimeErrorTestSuites:1,testResults:[
        {name:'src/characteristic-authoring.test.tsx',status:'failed',message:'Test suite failed to run\nEPERM: operation not permitted, open jest-transform-cache',endTime:1300,assertionResults:[]},
        {name:'src/passing.test.ts',status:'passed',message:'',endTime:1400,assertionResults:[{status:'passed',failureMessages:[]}]}
    ]};
    assert.deepEqual(valueOrThrow(adapter(JSON.stringify(raw))),{status:false,errors:['src/characteristic-authoring.test.tsx: Test suite failed to run\nEPERM: operation not permitted, open jest-transform-cache'],metrics:{tests:226,passed:226,failed:0,skipped:0,todo:0,suites:54,failedSuites:1,runtimeErrorSuites:1},profile:{durationMs:400}});
    const assertion={name:'src/bad.test.ts',status:'failed',message:'Duplicate summary of assertion failure',endTime:1400,assertionResults:[{status:'failed',failureMessages:['Expected 1, received 2']}]};
    const missing={name:'src/missing.test.ts',status:'failed',message:'',endTime:1500,assertionResults:[]};
    assert.deepEqual(valueOrThrow(adapter(JSON.stringify({...raw,testResults:[...raw.testResults,assertion,missing]}))).errors,[
        'src/characteristic-authoring.test.tsx: Test suite failed to run\nEPERM: operation not permitted, open jest-transform-cache',
        'Expected 1, received 2','src/missing.test.ts: Test suite failed without a recorded message'
    ]);
    const root=await fixture(t,{command:'global:node producer.cjs',result:[{scope:'modules',file:'result.json',extractor:'jq',extract}]},'test');
    await writeFile(join(root,'producer.cjs'),"const fs=require('node:fs');fs.writeFileSync('a/result.json',"+JSON.stringify(JSON.stringify(raw))+");console.log('IRRELEVANT_OTHER_MODULE_OUTPUT');process.exit(1)");
    const run=await runCli(root,['test','--all']);
    assert.equal(run.status,1,run.stderr);
    assert.match(run.stdout,/226 passed, 0 failed, 226 total\. 1 failed test suite\(s\)/);
    assert.match(run.stdout,/src\/characteristic-authoring\.test\.tsx: Test suite failed to run/);
    assert.match(run.stdout,/EPERM: operation not permitted/);
    assert.doesNotMatch(run.stdout,/IRRELEVANT_OTHER_MODULE_OUTPUT/);
    const report=await readFile(reportPath(run),'utf8');
    assert.match(report,/src\/characteristic-authoring\.test\.tsx: Test suite failed to run/);
    assert.match(report,/EPERM: operation not permitted/);
    assert.match(report,/failedSuites=1, runtimeErrorSuites=1/);
    assert.doesNotMatch(report,/IRRELEVANT_OTHER_MODULE_OUTPUT|Output tail \(unstructured\)/);
    assert.match(await readFile(join(root,'.log'),'utf8'),/IRRELEVANT_OTHER_MODULE_OUTPUT/);
});
