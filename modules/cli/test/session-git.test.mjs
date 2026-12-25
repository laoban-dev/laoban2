import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,readdir,rename,rm,stat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
const {runCommander}=require('@laoban/cli-commander');
const {nativeCommandServices,registerCommands}=require('../src/commands');
const {formatGitSnapshot,readSessionGit}=require('../src/session-git');
const {localFileAccess}=require('@laoban/config-discovery/local');
const {localGitSnapshot}=require('@laoban/module-discovery/local');
const {localObservationStore}=require('@laoban/session/local');

test('record Git facts before execution; history uses saved facts after Git disappears; preview and disabled metadata do not capture',async t=>{
    const root=await mkdtemp(join(tmpdir(),'laoban-session-git-'));t.after(()=>rm(root,{recursive:true,force:true}));
    const local=join(root,'.laoban'),module=join(root,'alpha'),sessions=join(local,'sessions');
    await mkdir(local);await mkdir(module);
    await writeFile(join(module,'module.laoban.yaml'),'name: alpha\n');
    await writeFile(join(module,'tracked.txt'),'original');
    await writeFile(join(local,'laoban.yaml'),JSON.stringify({name:'example',scripts:{task:{description:'Task',status:true,script:'file:rmFile(tracked.txt)'}}}));
    await writeFile(join(root,'.gitignore'),'.log\n.laoban/sessions/\n.laoban/status/\n.laoban/profile/\n.laoban/config.yaml\n');
    const git=(...args)=>execFileSync('git',['-C',root,...args],{encoding:'utf8',stdio:'pipe'});
    git('init','-q');git('config','user.name','Fixture');git('config','user.email','fixture@example.invalid');git('config','commit.gpgsign','false');
    git('add','.');git('commit','-qm','Saved subject','-m','Saved body');
    const sha=git('rev-parse','HEAD').trim(),message=git('show','--no-patch','--format=format:%B','HEAD');
    let captures=0;
    const run=async(...args)=>{
        let stdout='',stderr='';
        const output={writeOut:s=>{stdout+=s},writeErr:s=>{stderr+=s}};
        const services={...nativeCommandServices(output.writeOut,output.writeErr),cwd:()=>root,
            gitSnapshot:async dir=>{captures++;assert.equal(dir,root);return localGitSnapshot(dir);}};
        const code=await runCommander({name:'laoban',description:'test'},(cli,command)=>registerCommands(cli,command,services),args,output);
        assert.equal(code,0,stderr);return stdout;
    };
    await run('task','--build','--dry-run');assert.equal(captures,0);
    await assert.rejects(stat(sessions),{code:'ENOENT'});
    await run('task','--build','--module','^alpha$');
    const [first]=await readdir(sessions);
    const clean={kind:'repository',commitSha:sha,commitMessage:message,dirty:false,changedFiles:[]};
    const read=async id=>JSON.parse(await readFile(join(sessions,id,'session.json'),'utf8')).invocation.metadata.git;
    assert.deepEqual(await read(first),clean);
    const completed=JSON.parse(await readFile(join(sessions,first,'result.json'),'utf8')).completionMetadata.git;
    assert.deepEqual(completed.changedFiles,['alpha/tracked.txt']);assert.equal(completed.dirty,true);
    const firstInvocation=JSON.parse(await readFile(join(sessions,first,'session.json'),'utf8')).invocation;
    assert.equal(firstInvocation.metadata.command,'task');
    assert.deepEqual(firstInvocation.metadata.selection,{module:'^alpha$'});
    const summary=JSON.parse(await run('admin','sessions','--session',first,'--json')).rows[0];
    assert.equal(summary.commandLine,'task --build --module "^alpha$"');
    // The command changed Git after the snapshot; the recorded session stays clean.
    assert.deepEqual((await localGitSnapshot(root)).changedFiles,['alpha/tracked.txt']);
    git('restore','alpha/tracked.txt');
    await writeFile(join(module,'dirty.txt'),'changed');
    await run('task','--make');
    const second=(await readdir(sessions)).find(id=>id!==first);
    const dirty={...clean,dirty:true,changedFiles:['alpha/dirty.txt']};
    assert.deepEqual(await read(second),dirty);assert.equal(captures,4);
    await rename(join(root,'.git'),join(root,'git-backup'));
    assert.equal((await localGitSnapshot(root)).kind,'unavailable');
    const json=JSON.parse(await run('admin','metrics','--session',second,'--json'));
    assert.deepEqual(json.git,dirty);
    const display=await run('admin','metrics','--session',second);
    assert.equal(display.split('Git: '+sha.slice(0,12)+' [dirty] — Saved subject').length,3);
    assert.ok(display.trimEnd().endsWith('Git: '+sha.slice(0,12)+' [dirty] — Saved subject'));
    assert.doesNotMatch(display,/dirty\.txt|Saved body/);
    assert.equal(captures,4);
    assert.deepEqual(await read(first),clean);
    // Failure-only mode does not need Git to select modules or execute.
    const observations=localObservationStore(local);
    const latest=(await observations.readStatus()).value.find(r=>r.session===second&&r.attribution.module==='alpha');
    await observations.appendStatus({...latest,instance:'forced-failure',finishedAt:'2099-01-01T00:00:00Z',succeeded:false,exitCode:1,errors:['fixture failure']},'alpha');
    await run('task','--failing');assert.equal(captures,6);
    const third=(await readdir(sessions)).find(id=>id!==first&&id!==second);
    assert.deepEqual(await read(third),{kind:'unavailable',reason:'Git snapshot unavailable'});
    await writeFile(join(local,'config.yaml'),'session:\n  metadata: false\n');
    await run('task','--build');assert.equal(captures,6);
    const fourth=(await readdir(sessions)).find(id=>id!==first&&id!==second&&id!==third);
    await assert.rejects(stat(join(sessions,fourth,'session.json')),{code:'ENOENT'});
});

test('old or missing metadata is optional, malformed and mismatched sessions are ignored, display sanitises controls',async t=>{
    const root=await mkdtemp(join(tmpdir(),'laoban-session-git-read-'));t.after(()=>rm(root,{recursive:true,force:true}));
    const session='2026-12-24-001-task',dir=join(root,'.laoban','sessions',session);
    await mkdir(dir,{recursive:true});
    const file=join(dir,'session.json'),git={kind:'repository',commitSha:'a'.repeat(40),commitMessage:'Subject\u001b[31m\nBody',dirty:false,changedFiles:[]};
    const read=()=>readSessionGit(localFileAccess,root,session);
    assert.equal(await read(),undefined);
    for(const doc of [{schema:1,session,invocation:{}},{schema:1,session:'wrong',invocation:{git}},{schema:1,session,invocation:{git:{...git,dirty:true}}}]){
        await writeFile(file,JSON.stringify(doc));assert.equal(await read(),undefined);
    }
    await writeFile(file,'{bad');assert.equal(await read(),undefined);
    await writeFile(file,JSON.stringify({schema:1,session,invocation:{git}}));
    assert.deepEqual(await read(),git);
    await writeFile(file,JSON.stringify({schema:1,session,invocation:{metadata:{command:'task',git}}}));
    assert.deepEqual(await read(),git);
    assert.equal(await readSessionGit(localFileAccess,root,'../other'),undefined);
    assert.equal(formatGitSnapshot(git),'Git: aaaaaaaaaaaa — Subject [31m');
    assert.equal(formatGitSnapshot({kind:'unavailable',reason:'no Git'}),'Git: unavailable');
});
