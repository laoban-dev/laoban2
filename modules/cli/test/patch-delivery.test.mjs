import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {execFileSync} from 'node:child_process';
import {mkdtemp,mkdir,writeFile,readFile,rm,readdir,utimes,truncate} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {runCli} from '../test-support/cli-fixture.mjs';
const {encodeArchive,decodeArchive}=createRequire(import.meta.url)('@laoban/zip-io');
const bytes=s=>new TextEncoder().encode(s);
async function fixture(t,{fail=false}={}){
    const temp=await mkdtemp(join(tmpdir(),'laoban-patch-'));t.after(()=>rm(temp,{recursive:true,force:true}));
    const root=join(temp,'repo'),incoming=join(temp,'downloads');
    await mkdir(join(root,'.laoban'),{recursive:true});await mkdir(join(root,'modules','a'),{recursive:true});await mkdir(incoming);
    const git=(...args)=>execFileSync('git',['-C',root,...args],{encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
    git('init','-q');git('config','user.name','Test');git('config','user.email','test@example.invalid');git('config','commit.gpgsign','false');
    const put=(name,s)=>writeFile(join(root,name),s);
    await put('.gitignore','*.zip\n.log\n.laoban/config.yaml\n.laoban/sessions/\n.laoban/status/\n.laoban/profile/\n.laoban/results/\n');
    await put('.laobanKeep','/.laoban/laoban.yaml\n');
    await put('.laoban/laoban.yaml',JSON.stringify({name:'@test/project',scripts:{check:{description:'Verify',script:'global:node -e "console.log(\'DELIVERY-CHECK\');process.exit('+ (fail?7:0)+')"' }}}));
    await put('.laoban/config.yaml',JSON.stringify({patches:{directory:incoming,gitHistoryDepth:1}}));
    await put('modules/a/module.laoban.yaml',JSON.stringify({name:'a'}));await put('source.txt','original\n');await put('other.txt','original\n');
    git('add','.');git('commit','-qm','initial');
    const sha=()=>git('rev-parse','HEAD');
    const make=async (name='one-patch.zip',overrides={},file='source.txt',contents='changed\n')=>{
        const base=sha();await put(file,contents);
        const patch=execFileSync('git',['-C',root,'diff','--binary','--',file],{encoding:'utf8'});
        git('restore','--',file);
        const manifest={version:1,project:'@test/project',baseRevision:base,thread:{id:'review',title:'Review'},change:{id:'first',attempt:1},...overrides};
        const path=join(incoming,name);const files=[['change.yaml',JSON.stringify(manifest)],['change.patch',patch],['commit.txt','fix: verified change\n\nExplain purpose']];
        await writeFile(path,await encodeArchive(files.map(([path,s])=>({path,bytes:bytes(s),modifiedAt:new Date(2000,0,1)}))));
        return path;
    };
    const run=(...args)=>runCli(root,['patch',...args]);
    const ok=async(...args)=>{const r=await run(...args);assert.equal(r.status,0,r.stderr+'\n'+r.stdout);return r.stdout;};
    const bad=async(...args)=>{const r=await run(...args);assert.notEqual(r.status,0,r.stdout);return r;};
    return {root,incoming,git,put,sha,make,run,ok,bad};
}
test('intake verifies, stages only patch, commits explicitly, advances thread, finds older integrated change',async t=>{
    const f=await fixture(t),before=f.sha();
    await f.make();
    assert.match(await f.ok('status'),/NEW review\/first/);assert.equal(f.git('status','--porcelain'),'');
    const output=await f.ok('receive');assert.match(output,/DELIVERY-CHECK/);assert.match(output,/Delivery verified/);
    assert.equal(f.sha(),before);assert.equal(f.git('status','--porcelain'),'M  source.txt');
    assert.equal(f.git('tag','--list','laoban/thread/*'),'');
    const pending=JSON.parse(await f.ok('status','--json'));assert.equal(pending.pending.phase,'verified');assert.equal(pending.revision,before);
    f.git('config','tag.gpgSign','true');
    await f.ok('commit');const committed=f.sha();
    assert.notEqual(committed,before);assert.equal(f.git('cat-file','-t','laoban/thread/review'),'commit');assert.equal(f.git('rev-parse','laoban/thread/review'),committed);
    assert.match(f.git('log','-1','--format=%B'),/Development-Thread: review\nChange-Id: first\nChange-Attempt: 1/);
    assert.match(await f.ok('threads'),new RegExp('review\\s+'+committed));assert.equal(f.git('status','--porcelain'),'');
    // Advance shared integration history from a different thread.
    await f.make('two-patch.zip',{thread:{id:'migration',title:'Migration'},change:{id:'second',attempt:1}},'other.txt','next\n');
    await f.ok('receive');await f.ok('commit');assert.equal(f.git('rev-parse','laoban/thread/review'),committed);
    assert.equal(f.git('rev-parse','laoban/thread/migration'),f.sha());
    assert.match(await f.ok('thread','review'),/other.txt/);
    assert.equal(JSON.parse(await f.ok('status','--json')).pending,null);
    assert.match(await f.ok('status','--all'),/COMMITTED review\/first/); // outside configured depth 1
    await f.bad('receive');
});
test('failed check is never a commit or tag; explicit discard restores only matching pending delivery',async t=>{
    const f=await fixture(t,{fail:true}),before=f.sha();await f.make();
    const failed=await f.bad('receive');assert.match(failed.stdout,/Applied review\/first/);
    await f.bad('commit');assert.equal(f.sha(),before);assert.equal(f.git('tag','--list'),'');
    await f.put('source.txt','human edit\n');
    assert.match((await f.bad('discard')).stderr,/no longer matches/);
    assert.equal(await readFile(join(f.root,'source.txt'),'utf8'),'human edit\n');
    f.git('restore','--worktree','--','source.txt');await f.ok('discard');
    assert.equal(f.git('status','--porcelain'),'');assert.equal(await readFile(join(f.root,'source.txt'),'utf8'),'original\n');
});
test('conflict leaves tree alone, creates revision-identified archive; wrong project and dirty tree refused',async t=>{
    const f=await fixture(t);const file=await f.make();
    await f.make('wrong-patch.zip',{project:'@wrong/project',change:{id:'wrong',attempt:1}});
    assert.doesNotMatch(await f.ok('status'),/WRONG-PROJECT/);assert.match(await f.ok('status','--all'),/WRONG-PROJECT/);
    assert.match((await f.bad('receive','--file',join(f.incoming,'wrong-patch.zip'))).stdout,/WRONG-PROJECT/);
    await f.put('other.txt','human\n');assert.match((await f.bad('receive','--file',file)).stderr,/not clean/);
    f.git('restore','--','other.txt');
    await f.put('source.txt','intervening\n');f.git('add','source.txt');f.git('commit','-qm','other change');
    const sha=f.sha(),r=await f.bad('receive','--file',file);
    assert.match(r.stdout,/Request rebase: review\/first/);assert.match(r.stdout,new RegExp(sha));assert.equal(f.git('status','--porcelain'),'');
    const archive=(await readdir(f.root)).find(n=>n.startsWith('review-')&&n.endsWith('.zip'));assert.ok(archive);
    const entries=decodeArchive(await readFile(join(f.root,archive))),meta=JSON.parse(new TextDecoder().decode(entries.find(e=>e.path==='.laoban/review.json').bytes));
    assert.equal(meta.commitSha,sha);assert.equal(meta.dirty,false);assert.equal(await readFile(join(f.root,'source.txt'),'utf8'),'intervening\n');
});
test('newest attempt wins, ambiguous deliveries require selection, changed index blocks commit',async t=>{
    const f=await fixture(t);await f.make('first-patch.zip');
    const latest=await f.make('second-patch.zip',{change:{id:'first',attempt:2}});
    await f.make('independent-patch.zip',{change:{id:'independent',attempt:1}},'other.txt');
    assert.match(await f.ok('status','--all'),/SUPERSEDED review\/first #1/);
    assert.match((await f.bad('receive')).stderr,/Multiple deliveries/);assert.equal(f.git('status','--porcelain'),'');
    await f.ok('receive','--file',latest);await f.put('other.txt','unrelated\n');f.git('add','other.txt');
    assert.match((await f.bad('commit')).stderr,/no longer matches/);assert.equal(f.git('tag','--list'),'');
});

test('retry recovers exact verified commit if the local thread tag update was interrupted',async t=>{
    const f=await fixture(t);await f.make();await f.ok('receive');
    f.git('tag','laoban/thread',f.sha()); // Git ref name collision prevents writing child ref
    const failure=await f.bad('commit');assert.match(failure.stderr,/cannot lock ref|exists/);
    const committed=f.sha();assert.equal(f.git('status','--porcelain'),'');
    f.git('tag','-d','laoban/thread');await f.ok('commit');
    assert.equal(f.sha(),committed);assert.equal(f.git('rev-parse','laoban/thread/review'),committed);
});


test('inbox scans newest ZIPs without a filename restriction, ignores unrelated archives, and preserves explicit selection',async t=>{
    const f=await fixture(t);
    await f.put('.laoban/config.yaml',JSON.stringify({patches:{directory:f.incoming,scanLimit:5}}));
    const old=await f.make('old-patch.zip',{change:{id:'old',attempt:1}});
    const eligible=await f.make('current-PATCH.ZIP',{change:{id:'current',attempt:1}});
    const newest=await f.make('newest-patch.zip',{change:{id:'newest',attempt:1}},'other.txt');
    const notNamed=await f.make('ordinary-delivery.zip',{change:{id:'not-named',attempt:1}});
    const irrelevant=join(f.incoming,'ordinary-patch.zip');
    // Normal ZIP with a directory entry. Encoder disallows directory members,
    // so replace a same-length name in both local and central headers.
    const ordinary=Buffer.from(await encodeArchive([{path:'modulesX',bytes:bytes(''),modifiedAt:new Date(2000,0,1)}]));
    for(let i=0;(i=ordinary.indexOf('modulesX',i))!==-1;i+=8)ordinary[i+7]=47;
    await writeFile(irrelevant,ordinary);
    const huge=join(f.incoming,'huge-patch.zip');await writeFile(huge,'not a ZIP');await truncate(huge,65*1024*1024);
    for(const [path,n] of [[old,1],[eligible,2],[newest,3],[irrelevant,4],[huge,5],[notNamed,6]])await utimes(path,n,n);
    const result=JSON.parse(await f.ok('status','--json'));
    assert.deepEqual(result.deliveries.map(d=>d.manifest.change.id),['not-named','newest','current']);
    const output=await f.ok('status');assert.match(output,/NEW review\/not-named/);assert.doesNotMatch(output,/INVALID|huge|old/);
    assert.match(await f.ok('status','--file',old),/NEW review\/old/);
    assert.match(await f.ok('status','--file',notNamed),/NEW review\/not-named/);
    assert.match(await f.ok('status','--file',irrelevant),/INVALID/);
    await f.bad('receive');assert.equal(f.git('status','--porcelain'),'');
});

test('recognised but malformed delivery is diagnosed, and ignored archives do not block receive',async t=>{
    const f=await fixture(t);await f.make();
    await writeFile(join(f.incoming,'broken-patch.zip'),await encodeArchive([{path:'change.yaml',bytes:bytes('not a manifest'),modifiedAt:new Date(2000,0,1)}]));
    await writeFile(join(f.incoming,'normal-patch.zip'),'irrelevant');
    const output=await f.ok('status');assert.match(output,/INVALID.*broken-patch.zip/);assert.doesNotMatch(output,/normal-patch.zip/);
    await f.ok('receive');await f.ok('commit');
    assert.doesNotMatch(await f.ok('status'),/COMMITTED/);
    assert.match(await f.ok('status','--all'),/COMMITTED review\/first/);
});


test('unrelated ZIP inbox avoids expensive Git status and history acquisition',async t=>{
    const f=await fixture(t);
    await writeFile(join(f.incoming,'holiday.zip'),'irrelevant');
    await f.make('other-project.zip',{project:'@other/project'});
    const {nativeDeliveryAccess,gitProjectRoot}=createRequire(import.meta.url)('@laoban/node-git');
    const access=nativeDeliveryAccess(gitProjectRoot);
    const unexpected=()=>{throw Error('Unnecessary Git acquisition');};
    const result=await runCli(f.root,['patch','status','--json'],{patchAccess:{...access,status:unexpected,recent:unexpected,history:unexpected}});
    assert.equal(result.status,0,result.stderr);assert.deepEqual(JSON.parse(result.stdout).deliveries,[]);
});
