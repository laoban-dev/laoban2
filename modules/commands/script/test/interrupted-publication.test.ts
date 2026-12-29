import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,readdir,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {execFileSync} from 'node:child_process';
import {isErrors,value,valueOrThrow} from '@laoban/errors';
import type {GitSnapshot} from '@laoban/module-discovery';
import type {SessionDataAccess} from '@laoban/session';
import {inspectInterruptedPublication,publicationJournal} from '../src/interrupted-publication';

const id='2026-12-28-001-publish',sha='a'.repeat(40),later='b'.repeat(40);
const git=(commitSha=sha):GitSnapshot=>({kind:'repository',commitSha,commitMessage:'release',dirty:false,changedFiles:[]});
const operations=[
    ['releasePreflight','git fetch --tags origin'],['publish','laoban preparePublish --build'],
    ['commitRelease','git push origin HEAD'],['publish','laoban publishPackages --build'],
    ['tagRelease','git tag -a v1.2.3'],['tagRelease','git push origin refs/tags/v1.2.3'],
    ['publish','laoban cleanupRelease --build']
] as const;
const nodes=operations.map(([leaf,command],i)=>({id:String(i),rootScript:'publish',path:leaf==='publish'?[]:[{script:leaf}],
    action:{kind:'ready',executor:'shell',command}}));
const plan={nodes};
const start=(instance:string)=>({kind:'started',instance});
const done=(instance:string,code=0)=>({kind:'completed',instance,command:value({kind:'exited',code})});
const through=(n:number)=>nodes.slice(0,n).flatMap(node=>[start(node.id),done(node.id)]);
const source=(events:readonly unknown[],overrides:Partial<SessionDataAccess>={}):SessionDataAccess=>({
    history:async()=>value([]),
    invocation:async()=>({metadata:{command:'publish',releaseVersion:'1.2.3',git:git(later)}}),
    invocationIds:async()=>['002-publishPackages'],
    invocationMetadata:async()=>({schema:1,session:id,invocationId:'002-publishPackages',rootCommand:'publish',invocation:{metadata:{command:'publishPackages',git:git()}}}),
    result:async()=>undefined,plan:async()=>plan,activity:async()=>({active:true,events}),...overrides
});
const inspect=async(events:readonly unknown[],overrides:Partial<SessionDataAccess>={},current=git())=>
    valueOrThrow(await inspectInterruptedPublication(source(events,overrides),'.',id,current));

test('journal distinguishes completed, failed, started without completion and unobserved commands',()=>{
    const rows=publicationJournal('publish',plan,[...through(3),start('3'),done('3',8),start('4')]);
    assert.deepEqual(rows,[
        {phase:'Preflight',states:['completed']},{phase:'Preparation',states:['completed']},
        {phase:'Commit and push',states:['completed']},{phase:'Package upload',states:['failed']},
        {phase:'Tag and push',states:['started','unobserved']},{phase:'Cleanup',states:['unobserved']}
    ]);
    assert.equal(publicationJournal('publish',plan,[start('unrelated')]),undefined);
    assert.equal(publicationJournal('publish',plan,[start('0'),start('0')]),undefined);
    assert.equal(publicationJournal('publish',plan,[{kind:'completed',instance:'0',command:{}}]),undefined);
    assert.equal(publicationJournal('publish',{nodes:nodes.slice(0,4)},[]),undefined);
    assert.equal(publicationJournal('publish',{nodes:[...nodes].reverse()},[]),undefined);
});
test('interrupted upload, tag and cleanup yield only conditional, phase-specific next steps',async()=>{
    const upload=await inspect([...through(3),start('3')]);
    assert.match(upload,/active marker remains/);
    assert.match(upload,/confirm the original release process and its children have stopped/);
    assert.match(upload,/Package upload: 1 started, no completion recorded/);
    assert.match(upload,/Tag and push: 2 no start recorded/);
    assert.match(upload,/Recorded release commit: a{40}/);
    assert.match(upload,/laoban publishPackages --build --session 2026-12-28-001-publish/);
    assert.match(upload,/laoban verifyPublish --version 1.2.3/);
    assert.doesNotMatch(upload,/did not run|laoban tagRelease --build/);
    const tagging=await inspect([...through(4),start('4')]);
    assert.match(tagging,/laoban tagRelease --build --session 2026-12-28-001-publish/);
    assert.doesNotMatch(tagging,/laoban publishPackages --build/);
    const cleanup=await inspect([...through(6),start('6')]);
    assert.match(cleanup,/retry cleanupRelease --build/);
    assert.doesNotMatch(cleanup,/laoban (publishPackages|tagRelease) --build/);
    const completed=await inspect(through(7));
    assert.match(completed,/Tagging and cleanup completed in the journal/);
    assert.doesNotMatch(completed,/retry cleanupRelease/);
    const commit=await inspect([...through(2),start('2')],{invocationIds:async()=>[]});
    assert.match(commit,/A commit or push may have succeeded/);
    assert.match(commit,/Recorded release commit: unavailable/);
    assert.doesNotMatch(commit,/laoban (publishPackages|tagRelease) --build/);
});
test('mismatch, missing, custom or stale evidence never recommends a specific unsafe recovery',async()=>{
    const events=[...through(3),start('3')];
    const mismatch=await inspect(events,{},git(later));
    assert.match(mismatch,/HEAD does not match/);
    assert.doesNotMatch(mismatch,/laoban publishPackages --build/);
    const noRevision=await inspect(events,{invocationIds:async()=>[]});
    assert.match(noRevision,/No upload retry is advised/);
    for(const overrides of [{plan:async()=>undefined},{plan:async()=>({nodes:[nodes[0]]})},{activity:async()=>({active:false,events:[]}),invocationIds:async()=>[]}]){
        const result=await inspect(events,overrides);
        assert.match(result,/Insufficient phase evidence/);
        assert.doesNotMatch(result,/laoban (publishPackages|tagRelease) --build/);
    }
    const failed=await inspect(events,{result:async()=>({schema:1,session:id,completed:'2026-12-28T12:00:00Z',succeeded:false})});
    assert.match(failed,/laoban admin log --failure --session/);
    const complete=await inspect(events,{result:async()=>({schema:1,session:id,completed:'2026-12-28T12:00:00Z',succeeded:true})});
    assert.match(complete,/No interrupted-session recovery is needed/);
    assert.ok(isErrors(await inspectInterruptedPublication(source([],{invocation:async()=>({metadata:{command:'check'}})}),'.',id,git())));
    assert.ok(isErrors(await inspectInterruptedPublication(source([]),'.','../wrong',git())));
});

test('standalone upload and tag inspections use the recorded release revision and original guarded source',async()=>{
    const direct=(script:string,commands:readonly string[])=>({nodes:commands.map((command,i)=>({
        id:String(i),rootScript:script,path:[],action:{kind:'ready',executor:'npm-publish',command}
    }))});
    const upload=await inspect([start('0'),done('0'),start('1')],{
        invocation:async()=>({metadata:{command:'publishPackages',git:git()}}),
        plan:async()=>direct('publishPackages',['validate-git','pnpm publish'])
    });
    assert.match(upload,/Package upload: 1 started, no completion recorded/);
    assert.match(upload,/laoban publishPackages --build --session 2026-12-28-001-publish/);
    const original='2026-12-28-002-publishPackages';
    const tagging=await inspect([start('0')],{
        invocation:async(_root,session)=>session===id?{metadata:{command:'tagRelease',selection:{session:original}}}:
            {metadata:{command:'publishPackages',git:git()}},
        plan:async()=>direct('tagRelease',['git tag'])
    });
    assert.match(tagging,/laoban tagRelease --build --session 2026-12-28-002-publishPackages/);
    assert.doesNotMatch(tagging,/laoban publishPackages --build/);
});

const {runCli,sourcePreload,cli}=require('../test-support/cli-fixture.mjs') as {
    runCli:(root:string,args:string[])=>Promise<{status:number;stdout:string;stderr:string}>;
    sourcePreload:string[];cli:string
};

test('real publish writes recovery evidence with optional recording disabled; inspect a truncated session without dispatch or a new session',async t=>{
    const root=await mkdtemp(join(tmpdir(),'laoban-interrupted-publish-'));
    t.after(()=>rm(root,{recursive:true,force:true}));
    await mkdir(join(root,'.laoban'));await mkdir(join(root,'a'));
    await writeFile(join(root,'a','module.laoban.yaml'),JSON.stringify({name:'a'}));
    await writeFile(join(root,'.laoban','version.yaml'),'version: 1.2.3\nalpha: 0\nbeta: 0\nrc: 0\n');
    await writeFile(join(root,'.laoban','config.yaml'),JSON.stringify({session:{metadata:false,plan:false,events:false,result:false}}));
    await writeFile(join(root,'.gitignore'),'.laoban/sessions/\n.laoban/status/\n.laoban/profile/\n.log\ntrace.txt\n');
    const nested=(name:string)=>'global:'+ [process.execPath,...sourcePreload,cli].map(s=>'"'+s+'"').join(' ')+' '+name+' --build';
    const shell=(command:string)=>({command:'global:'+command,singleton:true});
    const scripts={
        publish:{description:'Publish',script:[
            {command:'script:releasePreflight'},{command:nested('preparePublish'),singleton:true},
            {command:'script:commitRelease'},{command:nested('publishPackages'),singleton:true},
            {command:'script:tagRelease'},{command:nested('cleanupRelease'),singleton:true}
        ]},
        releasePreflight:{description:'Preflight',script:shell('node trace.cjs preflight')},
        preparePublish:{description:'Prepare',script:shell('node trace.cjs prepare')},
        commitRelease:{description:'Commit',script:[shell('git add -A'),shell('git commit -m release'),shell('node trace.cjs push')]},
        publishPackages:{description:'Upload',script:shell('node trace.cjs upload')},
        tagRelease:{description:'Tag',script:[shell('node trace.cjs tag'),shell('node trace.cjs tag-push')]},
        cleanupRelease:{description:'Cleanup',script:shell('node trace.cjs cleanup')}
    };
    await writeFile(join(root,'.laoban','laoban.yaml'),JSON.stringify({name:'fixture',scripts}));
    await writeFile(join(root,'trace.cjs'),"require('node:fs').appendFileSync('trace.txt',process.argv[2]+'\\n')");
    const localGit=(...args:string[])=>execFileSync('git',args,{cwd:root,encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
    localGit('init','-b','main');localGit('config','user.name','Release fixture');localGit('config','user.email','release@example.invalid');
    localGit('add','-A');localGit('commit','-m','initial');const initial=localGit('rev-parse','HEAD');
    await writeFile(join(root,'a','source.txt'),'release');
    const first=await runCli(root,['publish','--build']);
    assert.equal(first.status,0,first.stdout+first.stderr);
    const session=first.stdout.match(/^Session: (\S+) — publish /m)?.[1];
    assert.ok(session,first.stdout);
    const release=localGit('rev-parse','HEAD');assert.notEqual(release,initial);
    const sessions=join(root,'.laoban','sessions'),directory=join(sessions,session);
    const files=await readdir(directory);
    for(const name of ['session.json','plan.json','events.jsonl','result.json'])assert.ok(files.includes(name),name);
    const trace=await readFile(join(root,'trace.txt'),'utf8');
    const recordedPlan=JSON.parse(await readFile(join(directory,'plan.json'),'utf8')) as {nodes:readonly {id:string;action:{command:string}}[]};
    const upload=recordedPlan.nodes.find(node=>node.action.command.endsWith('publishPackages --build'));
    assert.ok(upload);
    const events=(await readFile(join(directory,'events.jsonl'),'utf8')).trim().split('\n').map(line=>JSON.parse(line) as {kind:string;instance:string});
    const cutoff=events.findIndex(e=>e.kind==='started'&&e.instance===upload.id);
    assert.ok(cutoff>=0);
    const finished=await runCli(root,['publish','--recover','--session',session]);
    assert.match(finished.stdout,/No interrupted-session recovery is needed/);
    // Model abrupt termination: durable root evidence survives, no final
    // result or completion event for the upload; active marker is stale.
    await rm(join(directory,'result.json'));
    await writeFile(join(directory,'events.jsonl'),events.slice(0,cutoff+1).map(e=>JSON.stringify(e)).join('\n')+'\n{"kind":');
    await writeFile(join(directory,'.active'),'active\n');
    const before=await readdir(sessions);
    const children=await readdir(join(directory,'invocations'));
    const uploadChild=children.find(child=>/^\d+-publishPackages$/.test(child));
    assert.ok(uploadChild);
    const childResult=join(directory,'invocations',uploadChild,'result.json');
    const childCompleted=await runCli(root,['publish','--recover','--session',session]);
    assert.match(childCompleted.stdout,/Nested upload invocation: completed successfully/);
    assert.ok(childCompleted.stdout.includes('laoban tagRelease --build --session '+session),childCompleted.stdout);
    assert.doesNotMatch(childCompleted.stdout,/laoban publishPackages --build/);
    await rm(childResult);
    const recovered=await runCli(root,['publish','--recover','--session',session]);
    assert.equal(recovered.status,0,recovered.stderr);
    assert.match(recovered.stdout,/Package upload: 1 started, no completion recorded/);
    assert.match(recovered.stdout,/active marker remains/);
    assert.ok(recovered.stdout.includes('Recorded release commit: '+release),recovered.stdout);
    assert.ok(recovered.stdout.includes('laoban publishPackages --build --session '+session),recovered.stdout);
    assert.equal(await readFile(join(root,'trace.txt'),'utf8'),trace);
    assert.deepEqual(await readdir(sessions),before);
    localGit('commit','--allow-empty','-m','unrelated');
    const mismatch=await runCli(root,['publish','--recover','--session',session]);
    assert.match(mismatch.stdout,/HEAD does not match/);
    assert.doesNotMatch(mismatch.stdout,/laoban publishPackages --build/);
    assert.equal(await readFile(join(root,'trace.txt'),'utf8'),trace);
    assert.deepEqual(await readdir(sessions),before);
    const invalid=await runCli(root,['publish','--recover']);
    assert.equal(invalid.status,1);
    assert.deepEqual(await readdir(sessions),before);
});
