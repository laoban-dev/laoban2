import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,writeFile,mkdir,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
import {runCli} from '../test-support/cli-fixture';
import {decodeArchive,encodeArchive} from '@laoban/zip-io';

async function repository(t:{after:(fn:()=>Promise<void>)=>void}){
    const root=await mkdtemp(join(tmpdir(),'laoban-release-notes-'));
    t.after(()=>rm(root,{recursive:true,force:true}));
    const git=(...args:string[])=>execFileSync('git',['-C',root,...args],{encoding:'utf8'}).trim();
    git('init','-q','-b','main');git('config','user.name','Tester');git('config','user.email','test@example.invalid');
    git('config','commit.gpgSign','false');
    const commit=(message:string)=>{git('commit','--allow-empty','-m',message);return git('rev-parse','HEAD');};
    const run=async(...args:string[])=>runCli(root,['release','notes',...args]);
    const ok=async(...args:string[])=>{const result=await run(...args);assert.equal(result.status,0,result.stderr);return result.stdout;};
    return {root,git,commit,run,ok};
}

async function configureProject(root:string){
    await mkdir(join(root,'.laoban'));
    await writeFile(join(root,'.laoban','laoban.yaml'),'name: "@test/releases"\n');
    await writeFile(join(root,'.laoban','init.yaml'),'prompt: "Project ${project}: ${task}"\ndeliveryInstructions:\n  - type: file\n    path: .laoban/AI_DELIVERY.md\n');
    await writeFile(join(root,'.laoban','AI_DELIVERY.md'),'Return a Laoban delivery ZIP.\n');
    await writeFile(join(root,'.gitignore'),'*.zip\n.log\n.laoban/config.yaml\n.laoban/state/\n.laoban/sessions/\n.laoban/cache/\n.laoban/status/\n.laoban/profile/\n.laoban/results/\n.laoban/.history.lock\n');
}
async function readHandover(output:string){
    const archive=output.match(/^Review ZIP: (.+)$/m)?.[1];
    assert.ok(archive,output);
    const entries=decodeArchive(await readFile(archive));
    return (path:string)=>{
        const file=entries.find(e=>e.path===path);assert.ok(file,path);
        return new TextDecoder().decode(file.bytes);
    };
}

function assertDownloadableDelivery(prompt:string,version:string){
    assert.match(prompt,/## Delivery requirements\n\n/);
    assert.ok(prompt.includes('laoban-release-notes-'+version+'.zip containing exactly change.yaml, change.patch, commit.txt at its root'));
    assert.ok(prompt.includes('docs/releases/'+version+'.md as UTF-8 Markdown with LF line endings'));
    assert.match(prompt,/Return a download link to the actual ZIP file, not merely Markdown inline/);
}

test('prepare reuses the exact Git range, the authored version and the existing clipboard',async t=>{
    const {root,git,commit,ok,run}=await repository(t);
    await configureProject(root);git('add','.');
    const initial=commit('old baseline');git('tag','v1.0.0');
    const prior=commit('already released');git('tag','v1.1.0');
    const legacy=commit('fix: older patch\n\nOld body\n\nDevelopment-Thread: release\nChange-Id: older\nChange-Attempt: 1');
    const modern=commit('feat: new patch\n\nNew body\n\nDevelopment-Thread: release\nChange-Id: new\nChange-Attempt: 1\nPatch-Number: 313\nDelivery-Zip: release-history.zip');
    const head=commit('docs: manual\n\nManual body');
    await writeFile(join(root,'.laoban','version.yaml'),'version: "1.2.0"\nalpha: 0\nbeta: 0\nrc: 0\n');
    await mkdir(join(root,'nested'));const before=git('status','--porcelain'),tags=git('tag');
    const data=JSON.parse(await ok('prepare','--json','--directory',join(root,'nested')));
    assert.equal(data.plannedVersion,'1.2.0');assert.equal(data.notesPath,'docs/releases/1.2.0.md');
    assert.equal(data.revision,head);assert.equal(data.baseline.revision,prior);assert.equal(data.target,null);
    assert.equal(data.dirty,true);
    assert.deepEqual(data.commits.map((c:{revision:string})=>c.revision),[head,modern,legacy]);
    assert.equal(data.commits[0].delivery,null);assert.equal(data.commits[1].delivery.patchNumber,313);
    assert.equal(data.commits[2].delivery.patchNumber,undefined);
    const comparison=await runCli(root,['release','changes','--json']);
    assert.equal(comparison.status,0,comparison.stderr);
    const {plannedVersion,notesPath,...evidence}=data;
    assert.deepEqual(evidence,JSON.parse(comparison.stdout),'notes must retain all comparison evidence');
    const override=JSON.parse(await ok('prepare','--version','2.0.0','--since','1.0.0','--json'));
    assert.equal(override.plannedVersion,'2.0.0');assert.equal(override.baseline.revision,initial);
    assert.equal(override.commits.length,4);
    const copied:string[]=[];
    const result=await runCli(root,['release','notes','prepare'],{copyToClipboard:async text=>{copied.push(text);}});
    assert.equal(result.status,0,result.stderr);assert.equal(copied.length,1);
    const prompt=copied[0]!;
    assert.match(result.stdout,/AI prompt copied to clipboard/);
    assert.match(result.stdout,/laoban patch receive/);
    assert.doesNotMatch(result.stdout,/Manual body/);
    const archive=await readHandover(result.stdout);
    assert.equal(archive('.laoban/handover/FOR_AI.md'),prompt);
    assertDownloadableDelivery(prompt,'1.2.0');
    assert.match(result.stdout,/Download the actual Laoban delivery ZIP \(not inline Markdown\)/);
    assert.deepEqual(JSON.parse(archive('.laoban/handover/task.json')),{version:1,project:'@test/releases',thread:{id:'releases',title:'releases'}});
    assert.equal(JSON.parse(archive('.laoban/review.json')).commitSha,head);
    assert.equal(archive('.laoban/handover/context/.laoban/AI_DELIVERY.md'),'Return a Laoban delivery ZIP.\n');
    for(const expected of ['# 1.2.0','Old body','New body','Manual body','release-history.zip','"patchNumber": 313'])
        assert.ok(prompt.includes(expected),expected);
    assert.match(prompt,/change.yaml, change.patch, commit.txt/);
    assert.match(prompt,/Create or update only docs\/releases\/1.2.0.md/);
    assert.match(prompt,new RegExp('release-notes-1-2-0-'+head.slice(0,12)));
    assert.match((await run('prepare','--since','9.0.0')).stderr,/Unknown local release/);
    const jsonOnly=await runCli(root,['release','notes','prepare','--json'],{
        copyToClipboard:async()=>assert.fail('JSON should not copy automatically'),
        rebaseArchive:async()=>assert.fail('JSON should not build an archive')
    });
    assert.equal(jsonOnly.status,0,jsonOnly.stderr);assert.deepEqual(JSON.parse(jsonOnly.stdout),data);
    const redundant=await runCli(root,['release','notes','prepare','--clip'],{copyToClipboard:async()=>assert.fail('must not overwrite prompt')});
    assert.notEqual(redundant.status,0);assert.match(redundant.stderr,/omit --clip/);
    assert.equal(git('status','--porcelain'),before);assert.equal(git('rev-parse','HEAD'),head);assert.equal(git('tag'),tags);
});

test('plain Git repo supports evidence-only JSON; delivery needs an explicitly configured project',async t=>{
    const {root,git,commit,ok,run}=await repository(t);
    const head=commit('initial release');
    assert.match((await run('prepare')).stderr,/--version/);
    const data=JSON.parse(await ok('prepare','--version','1.0.0','--json'));
    assert.equal(data.baseline,null);assert.equal(data.commits[0].revision,head);
    const result=await run('prepare','--version','1.0.0');
    assert.notEqual(result.status,0);
    assert.match(result.stderr,/laoban.yaml|project name/);
    assert.equal(git('rev-parse','HEAD'),head);assert.equal(git('tag'),'');
});

test('clipboard failure provides complete prompt, archive, and next steps without changing Git or creating notes',async t=>{
    const {root,git,commit}=await repository(t);
    await configureProject(root);git('add','.');const head=commit('initial project');
    const result=await runCli(root,['release','notes','prepare','--version','2.0.0-rc.1'],{
        copyToClipboard:async()=>{throw Error('clipboard offline');}
    });
    assert.equal(result.status,0,result.stderr);
    assert.match(result.stdout,/Could not copy the AI prompt: clipboard offline/);
    assert.doesNotMatch(result.stdout,/AI prompt copied to clipboard/);
    const archive=await readHandover(result.stdout);
    const prompt=archive('.laoban/handover/FOR_AI.md');
    assert.ok(result.stdout.includes(prompt));
    assertDownloadableDelivery(prompt,'2.0.0-rc.1');
    assert.match(result.stdout,/Download the actual Laoban delivery ZIP \(not inline Markdown\)/);
    assert.match(result.stdout,/laoban patch receive/);
    assert.equal(JSON.parse(archive('.laoban/review.json')).commitSha,head);
    assert.equal(git('status','--porcelain'),'');
    await assert.rejects(readFile(join(root,'docs','releases','2.0.0-rc.1.md')));
});

test('a release-notes delivery can be received as an ordinary Laoban patch',async t=>{
    const {root,git,commit}=await repository(t);
    await configureProject(root);git('add','.');const head=commit('initial release');
    let prompt='';
    const result=await runCli(root,['release','notes','prepare','--version','1.0.0'],{copyToClipboard:async text=>{prompt=text;}});
    assert.equal(result.status,0,result.stderr);
    const handover=await readHandover(result.stdout);
    const task=JSON.parse(handover('.laoban/handover/task.json'));
    const baseline=JSON.parse(handover('.laoban/review.json')).commitSha;
    const change=prompt.match(/Use change ID ([a-z0-9-]+) and attempt 1/)?.[1];assert.ok(change);
    const note='docs/releases/1.0.0.md';
    await mkdir(join(root,'docs','releases'),{recursive:true});await writeFile(join(root,note),'# 1.0.0\n\nInitial release.\n');
    git('add',note);
    const patch=git('diff','--cached','--binary','--full-index')+'\n';
    git('reset','--hard','HEAD');
    const file=join(root,'release-notes.zip');
    const manifest={version:1,project:task.project,baseRevision:baseline,thread:task.thread,change:{id:change,attempt:1}};
    const members=[['change.yaml',JSON.stringify(manifest)],['change.patch',patch],['commit.txt','docs: record release 1.0.0\n']];
    await writeFile(file,await encodeArchive(members.map(([path,body])=>({path:path!,bytes:new TextEncoder().encode(body!),modifiedAt:new Date(2000,0,1)}))));
    const received=await runCli(root,['patch','receive','--file',file,'--defer-check']);
    assert.equal(received.status,0,received.stderr+'\n'+received.stdout);
    assert.equal(await readFile(join(root,note),'utf8'),'# 1.0.0\n\nInitial release.\n');
    assert.notEqual(git('rev-parse','HEAD'),head);
    assert.match(git('log','-1','--format=%B'),/Development-Thread: releases/);
    assert.equal(git('tag','--list','v*'),'');
});

test('reuses the existing release thread and source notes, and refuses a closed thread',async t=>{
    const {root,git,commit}=await repository(t);
    await configureProject(root);
    await mkdir(join(root,'docs','releases'),{recursive:true});
    await writeFile(join(root,'docs','releases','1.0.0.md'),'# Existing release notes\n');
    git('add','.');commit('initial');
    const started=await runCli(root,['patch','thread','start','releases','--title','Release work']);
    assert.equal(started.status,0,started.stderr);
    let prompt='';
    const prepared=await runCli(root,['release','notes','prepare','--version','1.0.0'],{copyToClipboard:async text=>{prompt=text;}});
    assert.equal(prepared.status,0,prepared.stderr);
    const archive=await readHandover(prepared.stdout);
    assert.deepEqual(JSON.parse(archive('.laoban/handover/task.json')).thread,{id:'releases',title:'Release work'});
    assert.equal(archive('docs/releases/1.0.0.md'),'# Existing release notes\n');
    assert.match(prompt,/Create or update only docs\/releases\/1.0.0.md/);
    const closed=await runCli(root,['patch','thread','close','releases']);
    assert.equal(closed.status,0,closed.stderr);
    const blocked=await runCli(root,['release','notes','prepare','--version','1.0.0'],{
        rebaseArchive:async()=>assert.fail('closed thread must not create a review'),
        copyToClipboard:async()=>assert.fail('closed thread must not copy a prompt')
    });
    assert.notEqual(blocked.status,0);assert.match(blocked.stderr,/reopen releases/);
});

test('refuses to copy a prompt when HEAD moves during review capture',async t=>{
    const {root,git,commit}=await repository(t);
    await configureProject(root);git('add','.');commit('initial');
    const result=await runCli(root,['release','notes','prepare','--version','1.0.0'],{
        rebaseArchive:async()=>{commit('concurrent edit');return 'review.zip';},
        copyToClipboard:async()=>assert.fail('do not copy stale instructions')
    });
    assert.notEqual(result.status,0);
    assert.match(result.stderr,/HEAD changed while preparing release notes/);
});
