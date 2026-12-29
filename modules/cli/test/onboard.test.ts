import {test} from 'node:test';
import type {TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtemp,mkdir,writeFile,readFile,rm,readdir,access} from 'node:fs/promises';
import {join,dirname} from 'node:path';
import {tmpdir} from 'node:os';
import {decodeArchive,encodeArchive} from '@laoban/zip-io';
import {runCli} from '../test-support/cli-fixture';

const git=(root:string,...args:string[])=>execFileSync('git',['-C',root,...args],{encoding:'utf8',windowsHide:true});
const bytes=(text:string)=>new TextEncoder().encode(text);
async function fixture(t:TestContext){
    const parent=await mkdtemp(join(tmpdir(),'laoban-onboarding-')),root=join(parent,'project');
    t.after(()=>rm(parent,{recursive:true,force:true}));
    await mkdir(root);
    const put=async(path:string,text:string)=>{const target=join(root,path);await mkdir(dirname(target),{recursive:true});await writeFile(target,text);};
    const g=(...args:string[])=>git(root,...args).trim(),commit=(message:string)=>{g('add','.');g('commit','-qm',message);return g('rev-parse','HEAD');};
    g('init','-q');g('config','user.name','Test');g('config','user.email','test@example.invalid');g('config','commit.gpgsign','false');g('config','core.autocrlf','false');
    await put('package.json','{"name":"@example/existing","private":true}\n');
    await put('packages/core/package.json','{"name":"@example/core"}\n');
    await put('packages/core/tsconfig.json','{}\n');
    await put('pnpm-lock.yaml','lockfileVersion: "9.0"\n');
    await put('.gitignore','node_modules/\nuser-owned.log\n');
    await put('node_modules/dep/package.json','{}\n');
    await put('nested/.laoban/laoban.yaml','name: nested\n');
    await put('nested/module.laoban.yaml','name: nested-module\n');
    await put('nested/package.json','{"name":"nested"}\n');
    const initial=commit('existing project');
    const run=(...args:string[])=>runCli(root,args);
    const ok=async(...args:string[])=>{const r=await run(...args);assert.equal(r.status,0,r.stdout+'\n'+r.stderr);return r.stdout;};
    const onboard=(...args:string[])=>ok('admin','onboard',...args);
    return {root,parent,put,g,commit,initial,run,ok,onboard,read:(path:string)=>readFile(join(root,path),'utf8')};
}
type Fixture=Awaited<ReturnType<typeof fixture>>;
async function archive(f:Fixture){
    const names=(await readdir(f.root)).filter(n=>n.startsWith('review-')&&n.endsWith('.zip')).sort();
    const entries=decodeArchive(await readFile(join(f.root,names.at(-1)!)));
    return new Map(entries.map(e=>[e.path,new TextDecoder().decode(e.bytes)]));
}
async function deliverStage(f:Fixture,thread:{id:string;title:string},change:string,changes:Record<string,string>){
    const baseRevision=f.g('rev-parse','HEAD');
    for(const [path,content] of Object.entries(changes)){await f.put(path,content);f.g('add','--',path);}
    const patch=git(f.root,'diff','--cached','--binary','--full-index');
    f.g('reset','--hard',baseRevision);
    const file=join(f.parent,change+'.zip');
    const modifiedAt=new Date('2026-01-01T00:00:00Z');
    const manifest=JSON.stringify({version:1,project:'@example/existing',baseRevision,thread,change:{id:change,attempt:1}});
    await writeFile(file,await encodeArchive([
        {path:'change.yaml',bytes:bytes(manifest),modifiedAt},
        {path:'change.patch',bytes:bytes(patch),modifiedAt},
        {path:'commit.txt',bytes:bytes('docs: '+change+'\n'),modifiedAt}]));
    return file;
}

test('onboarding inventory is read-only, ignores dependencies and nested projects, and derives the identity',async t=>{
    const f=await fixture(t);
    const status=JSON.parse(await f.onboard('status','--json'));
    assert.equal(status.project,'@example/existing');assert.equal(status.marker,false);
    assert.deepEqual(status.packageManifests,['package.json','packages/core/package.json']);
    assert.deepEqual(status.typescriptConfigs,['packages/core/tsconfig.json']);
    assert.deepEqual(status.packageManagers,['pnpm']);assert.deepEqual(status.moduleDescriptors,[]);
    assert.equal(f.g('rev-parse','HEAD'),f.initial);assert.equal(f.g('status','--porcelain'),'');
    await assert.rejects(access(join(f.root,'.laoban')));
});

test('bootstrap handover uses normal task and delivery protocol; subsequent stages use a fresh revision',async t=>{
    const f=await fixture(t);
    let copied='';
    const start=await runCli(f.root,['admin','onboard','start','--clip'],{copyToClipboard:async text=>{copied=text;}});
    assert.equal(start.status,0,start.stderr);assert.equal(copied,start.stdout);
    assert.match(copied,/Stage 1 — project setup/);assert.match(copied,/Stage 2 — architecture/);assert.match(copied,/Stage 3 — quality and technical debt/);
    const bootstrap=f.g('rev-parse','HEAD');
    assert.notEqual(bootstrap,f.initial);assert.equal(f.g('status','--porcelain'),'');
    assert.deepEqual(f.g('diff','--name-only',f.initial,bootstrap).split('\n').sort(),
        ['.gitignore','.laoban/AI_DELIVERY.md','.laoban/init.yaml','.laoban/laoban.yaml','.laobanKeep'].sort());
    const first=await archive(f),meta=JSON.parse(first.get('.laoban/review.json')!);
    const task=JSON.parse(first.get('.laoban/handover/task.json')!);
    assert.equal(meta.commitSha,bootstrap);assert.equal(meta.dirty,false);
    assert.equal(task.project,'@example/existing');assert.match(task.thread.id,/^onboarding-[a-f0-9]{12}$/);
    assert.ok(first.has('.laoban/handover/context/.laoban/AI_DELIVERY.md'));
    assert.ok(first.has('.laoban/handover/reference/typescript/.laoban/templates/library/template.yaml'));
    assert.match(first.get('.laoban/handover/FOR_AI.md')!,/ONE delivery per stage/);
    const stage1=await deliverStage(f,task.thread,'project-setup',{
        '.laoban/laoban.yaml':'name: "@example/existing"\nscripts:\n  check:\n    description: Existing check\n    script: file:pwd\n',
        'packages/core/module.laoban.yaml':'name: "@example/core"\nlanguage: typescript\n'});
    await f.ok('patch','receive','--file',stage1,'--defer-check');
    assert.match(await f.ok('patch','status'),/pending|verification|unverified/i);
    await f.ok('patch','verify');
    const stage1Revision=f.g('rev-parse','HEAD');
    await f.ok('task','restart',task.thread.id);
    const restarted=await archive(f);
    assert.equal(JSON.parse(restarted.get('.laoban/review.json')!).commitSha,stage1Revision);
    assert.match(restarted.get('.laoban/handover/FOR_AI.md')!,/Stage 2 — architecture/);
    assert.ok(restarted.has('.laoban/handover/reference/typescript/.laoban/templates/library/template.yaml'));
    assert.match(restarted.get('.laoban/handover/FOR_AI.md')!,/project-setup/);
    const stage2=await deliverStage(f,task.thread,'components',{
        '.laoban/components.yaml':'foundation:\n  description: Shared logic\n  dependsOn: []\n',
        'packages/core/module.laoban.yaml':'name: "@example/core"\nlanguage: typescript\ncomponent: foundation\n'});
    await f.ok('patch','receive','--file',stage2);
    const stage3=await deliverStage(f,task.thread,'initial-debt',{'.laoban/debt-types.yaml':'{}\n','.laoban/debt.yaml':'{}\n'});
    await f.ok('patch','receive','--file',stage3);
    assert.equal(f.g('rev-parse','laoban/thread/'+task.thread.id),f.g('rev-parse','HEAD'));
    assert.equal(f.g('status','--porcelain'),'');
    assert.match(await f.onboard('status'),/Debt inventory: present/);
    const before=f.g('rev-parse','HEAD');
    const remove=await f.onboard('remove','--dry-run');assert.match(remove,/\.laoban\//);assert.match(remove,/refs\/tags\/laoban\/thread\//);
    assert.equal(f.g('status','--porcelain'),'');
    await f.onboard('remove');
    await assert.rejects(access(join(f.root,'.laoban')));
    await assert.rejects(access(join(f.root,'packages/core/module.laoban.yaml')));
    assert.deepEqual(await f.read('.gitignore'),'node_modules/\nuser-owned.log\n');
    assert.equal(await f.read('packages/core/package.json'),'{"name":"@example/core"}\n');
    assert.equal(await f.read('nested/.laoban/laoban.yaml'),'name: nested\n');
    assert.equal(await f.read('nested/module.laoban.yaml'),'name: nested-module\n');
    assert.equal(f.g('tag','--list','laoban/thread/*'),'');
    assert.equal(f.g('rev-parse','HEAD'),before);
});

test('dirty, legacy, nested and already onboarded projects are not overwritten',async t=>{
    const f=await fixture(t);
    await f.put('dirty.txt','uncommitted');
    assert.match((await f.run('admin','onboard','start')).stderr,/not clean/);
    await rm(join(f.root,'dirty.txt'));await f.put('laoban.json','{}');f.commit('legacy');
    assert.match((await f.run('admin','onboard','start')).stderr,/migration/);
    await rm(join(f.root,'laoban.json'));f.commit('remove legacy');
    assert.match((await f.run('admin','onboard','start','--directory',join(f.root,'nested'))).stderr,/Nested Laoban workspace/);
    await f.onboard('start');const revision=f.g('rev-parse','HEAD');
    assert.match((await f.run('admin','onboard','start')).stderr,/already started/);
    assert.equal(f.g('rev-parse','HEAD'),revision);
    await f.put('.laoban/sessions/active/.active','active');
    assert.match((await f.run('admin','onboard','remove')).stderr,/may be active/);
    assert.equal(f.g('status','--porcelain'),'');
});

test('archive failure leaves only committed seed; retry prepares the same bootstrap',async t=>{
    const f=await fixture(t);
    const failed=await runCli(f.root,['admin','onboard','start'],{rebaseArchive:async()=>{throw Error('archive failed');}});
    assert.notEqual(failed.status,0);assert.match(failed.stderr,/archive failed/);
    const head=f.g('rev-parse','HEAD');assert.notEqual(head,f.initial);assert.equal(f.g('status','--porcelain'),'');
    await f.onboard('start');assert.equal(f.g('rev-parse','HEAD'),head);
    assert.equal(JSON.parse((await archive(f)).get('.laoban/review.json')!).commitSha,head);
});

test('removal preserves user rules, unrelated Git tags and exported archives; a new onboarding has a distinct identity',async t=>{
    const f=await fixture(t);
    await f.onboard('start');
    const first=JSON.parse((await archive(f)).get('.laoban/handover/task.json')!);
    const ignore=await f.read('.gitignore');
    await f.put('.gitignore',ignore.replace('# End Laoban onboarding','custom.tmp\n# End Laoban onboarding'));
    f.commit('local ignore convention');f.g('tag','v1');
    await f.onboard('remove');
    assert.match(await f.read('.gitignore'),/custom\.tmp/);assert.equal(f.g('tag','--list'),'v1');
    const exports=(await readdir(f.root)).filter(n=>n.startsWith('review-')&&n.endsWith('.zip'));
    assert.equal(exports.length,1);
    await rm(join(f.root,exports[0]!)); // caller chooses what to do with old exports
    f.commit('remove Laoban');
    await f.onboard('start');
    const next=JSON.parse((await archive(f)).get('.laoban/handover/task.json')!);
    assert.notEqual(next.thread.id,first.thread.id);
    assert.equal(next.project,first.project);
});
