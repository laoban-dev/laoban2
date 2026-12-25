import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,readdir,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {runCli} from '../test-support/cli-fixture.mjs';

const reportPath=r=>r.stdout.match(/^Failure report: (.+)$/m)?.[1]?.trim();
async function fixture(t,script){
    const root=await mkdtemp(join(tmpdir(),'laoban-failure-'));t.after(()=>rm(root,{recursive:true,force:true}));
    await mkdir(join(root,'.laoban'));
    await writeFile(join(root,'.laoban','laoban.yaml'),JSON.stringify({name:'sample',scripts:{check:{description:'check',script}}}));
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
    assert.doesNotMatch(report,/IRRELEVANT_SUCCESS_LOG|failed=0/);
    const dry=await runCli(root,['check','--dry-run']);assert.equal(dry.status,0,dry.stderr);assert.equal(reportPath(dry),undefined);
    const success=await runCli(root,['check','--dry-run','--json']);assert.equal(success.status,0,success.stderr);
    assert.equal((await readdir(join(root,'.laoban','sessions'))).length,1);
});
test('unstructured failure tail is bounded; separate checks have separate report files; success leaves none',async t=>{
    const root=await fixture(t,'global:node producer.cjs');
    await writeFile(join(root,'producer.cjs'),"console.log('BEGIN_SHOULD_NOT_APPEAR'+ 'x'.repeat(40000)); console.log('ACTUAL_FAILURE');process.exit(8)");
    const one=await runCli(root,['check']),two=await runCli(root,['check']);
    for(const r of [one,two]){
        assert.equal(r.status,1);const report=await readFile(reportPath(r),'utf8');
        assert.match(report,/Output tail \(unstructured\)/);assert.match(report,/ACTUAL_FAILURE/);assert.match(report,/Exit code 8/);
        assert.doesNotMatch(report,/BEGIN_SHOULD_NOT_APPEAR/);assert.ok(report.length<6000);
    }
    assert.notEqual(reportPath(one),reportPath(two));
    await writeFile(join(root,'producer.cjs'),"console.log('ok')");
    const ok=await runCli(root,['check']);assert.equal(ok.status,0,ok.stderr);assert.equal(reportPath(ok),undefined);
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
    assert.doesNotMatch(report,/## Failed commands/);
});
test('failure report is independent of optional session metadata and result settings',async t=>{
    const root=await fixture(t,'shell:exit 9');
    await writeFile(join(root,'.laoban','config.yaml'),JSON.stringify({session:{metadata:false,result:false}}));
    const r=await runCli(root,['check']);
    assert.equal(r.status,1);const path=reportPath(r);assert.ok(path);
    assert.match(await readFile(path,'utf8'),/Exit code 9/);
});
