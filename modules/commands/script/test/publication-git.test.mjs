import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile, readdir} from 'node:fs/promises';
import {spawnSync} from 'node:child_process';
import {join} from 'node:path';
import {root, args} from '../test-support/publication-fixture.mjs';

test('real local Git lifecycle: failed prepare or upload blocks tagging and cleanup; registry verification is independent',async t=>{
    const {mkdtemp,mkdir,writeFile,rm,copyFile,stat}=await import('node:fs/promises');
    const {tmpdir}=await import('node:os');
    const base=await mkdtemp(join(tmpdir(),'laoban-release-lifecycle-'));t.after(()=>rm(base,{recursive:true,force:true}));
    const dir=join(base,'source'),remote=join(base,'remote.git');
    await mkdir(join(dir,'.laoban','bundles'),{recursive:true});await mkdir(join(dir,'app'));
    const git=(...a)=>{const r=spawnSync('git',a,{cwd:dir,encoding:'utf8'});assert.equal(r.status,0,r.stderr);return r.stdout.trim();};
    git('init','--bare',remote);git('init','-b','main');git('config','user.email','release@example.invalid');git('config','user.name','Release Fixture');git('remote','add','origin',remote);
    await copyFile(join(root,'.laoban','bundles','common.yaml'),join(dir,'.laoban','bundles','common.yaml'));
    await writeFile(join(dir,'.laoban','laoban.yaml'),'name: fixture\nparents: [bundles/common]\nvariables:\n  releaseCli: node release-fixture.cjs\n');
    await writeFile(join(dir,'.laoban','version.yaml'),'version: "1.2.3"\nalpha: 0\nbeta: 0\nrc: 0\n');
    await writeFile(join(dir,'app','module.laoban.yaml'),'name: app\nlanguage: fixture\n');
    await writeFile(join(dir,'.gitignore'),'.laoban/sessions/\n.laoban/cache/\n.laoban/status/\n.laoban/profile/\n.log\ntrace.txt\ndist/\n');
    await writeFile(join(dir,'release-fixture.cjs'),`const fs=require('node:fs');const name=process.argv[2];
if(name==='verifyPublish'&&process.env.FAIL_RELEASE===name)process.exit(10);
if(process.argv.includes('--dry-run'))process.exit(0);
fs.appendFileSync('trace.txt',name+'\\n');
if(process.env.FAIL_RELEASE===name)process.exit(10);
if(name==='preparePublish')fs.mkdirSync('dist',{recursive:true});
if(name==='cleanupRelease')fs.rmSync('dist',{recursive:true,force:true});`);
    git('add','-A');git('commit','-m','Initial');const initial=git('rev-parse','HEAD');
    await writeFile(join(dir,'app','new.txt'),'authored change');
    const run=fail=>spawnSync(process.execPath,[...args,'publish'],{cwd:dir,encoding:'utf8',timeout:60000,env:{...process.env,FAIL_RELEASE:fail??''}});
    const trace=async()=> (await readFile(join(dir,'trace.txt'),'utf8')).trim().split('\n');
    // Enable quality metrics for the failure cases: no release subprocess
    // (including the quality check) should run if the Git preflight fails.
    const config=join(dir,'.laoban','laoban.yaml'),originalConfig=await readFile(config,'utf8');
    await writeFile(config,originalConfig+'  qualityMetrics: true\n');
    git('checkout','-b','feature');
    let result=run();assert.notEqual(result.status,0);assert.match(result.stdout+result.stderr,/Publication requires master or main/);
    await assert.rejects(stat(join(dir,'trace.txt')),{code:'ENOENT'});
    git('checkout','main');
    git('commit','--allow-empty','-m','Remote ahead');git('push','origin','HEAD');
    git('reset','--soft',initial);
    result=run();assert.notEqual(result.status,0);assert.match(result.stdout+result.stderr,/push --dry-run.*failed/);
    await assert.rejects(stat(join(dir,'trace.txt')),{code:'ENOENT'});
    // Restore this disposable remote, not a real project remote.
    git('push','--force','origin','HEAD');
    await writeFile(config,originalConfig);
    result=run('preparePublish');assert.notEqual(result.status,0,result.stdout);assert.equal(git('rev-parse','HEAD'),initial);assert.equal(git('tag','--list'),'');assert.deepEqual(await trace(),['preparePublish']);assert.match(result.stdout,/Preparation: 1 failed/);assert.match(result.stdout,/Package upload: 1 not run/);
    result=run('publishPackages');assert.notEqual(result.status,0,result.stdout);const committed=git('rev-parse','HEAD');assert.notEqual(committed,initial);assert.equal(git('tag','--list'),'');assert.ok((await stat(join(dir,'dist'))).isDirectory());
    assert.deepEqual(await trace(),['preparePublish','preparePublish','publishPackages']);assert.match(result.stdout,/Package upload may be partial/);assert.match(result.stdout,/Tag and push: 2 not run/);
    const reportPath=result.stdout.match(/^Failure report: (.+)$/m)?.[1]?.trim();assert.ok(reportPath,result.stdout);
    const report=await readFile(reportPath,'utf8');
    assert.match(report,/Push release commit: 1 completed/);assert.match(report,/Package upload: 1 failed/);
    assert.match(report,/Create release tag: 1 not run/);assert.match(report,/laoban publishPackages --build/);
    // Verification would fail if invoked, but registry visibility is not part of publication.
    result=run('verifyPublish');assert.equal(result.status,0,result.stderr+'\n'+result.stdout);assert.equal(git('rev-parse','HEAD'),committed);assert.equal(git('rev-parse','v1.2.3^{}'),committed);assert.equal(git('ls-remote','origin','refs/tags/v1.2.3^{}').split('\t')[0],committed);
    assert.match(result.stdout,/Release 1.2.3 operations: all six phases completed/);assert.match(result.stdout,/laoban verifyPublish --version 1.2.3/);
    assert.deepEqual(await trace(),['preparePublish','preparePublish','publishPackages','preparePublish','publishPackages','cleanupRelease']);await assert.rejects(stat(join(dir,'dist')));
    const before=await trace();await writeFile(config,originalConfig+'  qualityMetrics: true\n');result=run();assert.notEqual(result.status,0);assert.match(result.stdout+result.stderr,/Release tag already exists/);assert.deepEqual(await trace(),before);
});
