import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,readdir,rm,stat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {execFileSync} from 'node:child_process';
import {sourcePreload,runCli} from '../test-support/cli-fixture.mjs';

const cli=fileURLToPath(new URL('../test-support/entry.cjs',import.meta.url));
const json=async path=>JSON.parse(await readFile(path,'utf8'));
const settings='localWorkers: 2\nsession:\n  plan: true\n  events: true\n';
async function fixture(t){
    const base=await mkdtemp(join(tmpdir(),'laoban-inherited-'));t.after(()=>rm(base,{recursive:true,force:true}));
    const root=join(base,'root'),other=join(base,'other');
    for(const dir of [root,other]){
        await mkdir(join(dir,'.laoban'),{recursive:true});
        for(const name of ['a','b']){
            await mkdir(join(dir,name));await writeFile(join(dir,name,'module.laoban.yaml'),'name: '+name+'\n');
            await writeFile(join(dir,name,'producer.cjs'),"require('node:fs').writeFileSync('report.json',JSON.stringify({tests:3,passed:3}));console.log(12345);");
        }
        await writeFile(join(dir,'.laoban','config.yaml'),settings);
        await writeFile(join(dir,'.gitignore'),'.log\n.laoban/sessions/\n.laoban/status/\n.laoban/profile/\nreport.json\n');
    }
    const launcher=join(base,'child.cjs');
    // Use Node's argv handling rather than quoting platform-specific ts-node paths.
    await writeFile(launcher,`const {spawnSync}=require('node:child_process');const result=spawnSync(process.execPath,${JSON.stringify([...sourcePreload,cli])}.concat(process.argv.slice(2)),{stdio:'inherit'});process.exitCode=result.status??1;`);
    const call=(args)=>'node "'+launcher.replaceAll('\\','/')+'" '+args;
    const scripts={
        leaf:{description:'Leaf',script:{command:'node producer.cjs',status:true,result:{scope:'module',file:'report.json',clean:{file:'report.json'},extractor:'jq',extract:'{status: true, profile: {durationMs: 10}, metrics: {tests: .tests, passed: .passed}}'}}},
        parallelLeaf:{description:'Parallel leaf',script:{command:'node -e "console.log(12345)"',status:true}},
        middle:{description:'Middle',script:[
            'global:'+call('leaf --build --all --module "^a$"'),
            'global:'+call('leaf --build --all --module "^a$"'),
            'global:'+call('admin metrics --script leaf --session current')
        ]},
        parallel:{description:'Parallel',script:call('parallelLeaf --build --all --module "^a$"')},
        fail:{description:'Fail',script:{command:'node -e "process.exit(7)"',status:true}},
        outerFail:{description:'Outer fail',script:['global:'+call('fail --build --all --module "^a$"'),'global:node -e "console.log(99999)"']},
        outer:{description:'Outer',script:['global:'+call('middle --build'),'global:'+call('leaf --build --dry-run'),'global:git commit --allow-empty -m "Nested release"']},
        cross:{description:'Cross workspace',script:'global:'+call('leaf --build --directory "'+other.replaceAll('\\','/')+'"')},
        preview:{description:'Preview',script:'global:'+call('leaf --build --dry-run')}
    };
    for(const dir of [root,other])await writeFile(join(dir,'.laoban','laoban.yaml'),JSON.stringify({name:'fixture',scripts}));
    const git=(...args)=>execFileSync('git',args,{cwd:root,encoding:'utf8'}).trim();
    git('init','-q');git('config','user.name','Fixture');git('config','user.email','fixture@example.invalid');git('config','commit.gpgsign','false');git('add','-A');git('commit','-qm','Initial');
    const sessions=join(root,'.laoban','sessions');
    const run=(...args)=>runCli(root,args);
    const admin=async(...args)=>{const r=await runCli(root,['admin',...args,'--json']);assert.equal(r.status,0,r.stderr);return JSON.parse(r.stdout);};
    return {root,other,sessions,run,admin,git};
}
test('nested CLI calls inherit root result, metrics and Git identity; repeated calls get distinct evidence',async t=>{
    const {root,sessions,run,admin,git}=await fixture(t),before=git('rev-parse','HEAD');
    let r=await run('outer','--build','--dry-run');assert.equal(r.status,0,r.stderr);await assert.rejects(stat(sessions));
    r=await run('outer','--build');assert.equal(r.status,0,r.stderr+'\n'+r.stdout);
    const [id,...extra]=await readdir(sessions);assert.equal(extra.length,0);
    const dir=join(sessions,id),docs=join(dir,'invocations');
    const calls=await readdir(docs);assert.equal(calls.length,3,'dry-run and history allocate no invocation');
    const records=await Promise.all(calls.map(c=>json(join(docs,c,'invocation.json'))));
    assert.deepEqual(records.map(c=>c.invocation.request.name).sort(),['leaf','leaf','middle']);
    const middle=records.find(c=>c.invocation.request.name==='middle');
    assert.ok(records.filter(c=>c.invocation.request.name==='leaf').every(c=>JSON.parse(c.parentInstance)[0]===middle.invocationId));
    for(const call of calls){
        assert.equal((await json(join(docs,call,'result.json'))).succeeded,true);
        assert.ok((await stat(join(docs,call,'events.jsonl'))).isFile());
        const plan=await json(join(docs,call,'plan.json'));
        assert.ok(plan.nodes.every(n=>n.logPath.includes('~v-')));
    }
    const result=await json(join(dir,'result.json'));assert.equal(result.succeeded,true);
    assert.equal(result.completionMetadata.git.commitSha,git('rev-parse','HEAD'));
    assert.equal((await json(join(dir,'session.json'))).invocation.metadata.git.commitSha,before);
    const rows=(await admin('sessions','--all')).rows;assert.equal(rows.length,1);assert.equal(rows[0].command,'outer');assert.equal(rows[0].gitAtEnd.commitMessage.trim(),'Nested release');
    const statuses=(await admin('status','--session',id,'--full','--invocation','outer')).records;
    assert.equal(statuses.length,4);assert.ok(statuses.every(s=>s.session===id&&s.script==='leaf'&&s.invocationId));
    assert.equal(new Set(statuses.map(s=>s.instance)).size,4);assert.equal(new Set(statuses.map(s=>s.logPath)).size,2);
    for(const s of statuses)assert.match(await readFile(join(dir,s.logPath),'utf8'),/^12345/);
    const metrics=await admin('metrics','--session',id,'--script','leaf');
    assert.equal(metrics.rows.length,2);assert.ok(metrics.rows.every(r=>r.attempts===2&&r.durationNs!==null));
    assert.deepEqual(metrics.totals[0].metrics,{tests:6,passed:6});
    const profile=(await admin('profile','--session',id,'--script','leaf','--full')).records;
    assert.equal(profile.length,4);
    assert.match(r.stdout,new RegExp('Session: '+id));
    assert.equal((await readFile(join(root,'a','.log'),'utf8')).split(/\r?\n/).filter(line=>line==='12345').length,2);
    await assert.rejects(stat(join(dir,'.active')));
    // A normal standalone call continues to allocate its own session.
    r=await run('leaf','--build');assert.equal(r.status,0,r.stderr);assert.equal((await readdir(sessions)).length,2);
});
test('parallel nested children, hard failure, another workspace and previews remain isolated',async t=>{
    const {root,other,sessions,run,admin}=await fixture(t);
    let r=await run('parallel','--build','-w','2');assert.equal(r.status,0,r.stderr+'\n'+r.stdout);
    const [parallel]=await readdir(sessions);
    const records=(await admin('status','--session',parallel,'--full')).records;
    assert.equal(records.length,2);assert.equal(new Set(records.map(x=>x.instance)).size,2);
    assert.equal((await readdir(join(sessions,parallel,'invocations'))).length,2);
    r=await run('outerFail','--build');assert.notEqual(r.status,0);assert.doesNotMatch(r.stdout,/99999/);
    const failed=(await admin('sessions','--failed')).rows;assert.equal(failed.length,1);assert.equal(failed[0].command,'outerFail');
    const faildir=join(sessions,failed[0].session,'invocations');
    const [call]=await readdir(faildir);assert.equal((await json(join(faildir,call,'result.json'))).succeeded,false);
    r=await run('cross','--build');assert.equal(r.status,0,r.stderr);
    const cross=(await admin('sessions','--command','^cross --build$')).rows[0];
    await assert.rejects(stat(join(sessions,cross.session,'invocations')));
    assert.equal((await readdir(join(other,'.laoban','sessions'))).length,1);
    r=await run('preview','--build');assert.equal(r.status,0,r.stderr);
    const preview=(await admin('sessions','--command','^preview --build$')).rows[0];
    await assert.rejects(stat(join(sessions,preview.session,'invocations')));
    assert.equal((await readdir(sessions)).length,4);
});
