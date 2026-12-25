import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {execFileSync} from 'node:child_process';
import {mkdtemp,mkdir,writeFile,readFile,rm,readdir,utimes,truncate,access,realpath} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {runCli} from '../test-support/cli-fixture.mjs';
const {encodeArchive,decodeArchive}=createRequire(import.meta.url)('@laoban/zip-io');
const bytes=s=>new TextEncoder().encode(s);
async function fixture(t,{fail=false,verificationScript}={}){
    const temp=await mkdtemp(join(tmpdir(),'laoban-patch-'));t.after(()=>rm(temp,{recursive:true,force:true}));
    const root=join(temp,'repo'),incoming=join(temp,'downloads');
    await mkdir(join(root,'.laoban'),{recursive:true});await mkdir(join(root,'modules','a'),{recursive:true});await mkdir(incoming);
    const git=(...args)=>execFileSync('git',['-C',root,...args],{encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
    git('init','-q');git('config','user.name','Test');git('config','user.email','test@example.invalid');git('config','commit.gpgsign','false');
    const put=(name,s)=>writeFile(join(root,name),s);
    await put('.gitignore','*.zip\n.log\n.laoban/config.yaml\n.laoban/sessions/\n.laoban/status/\n.laoban/profile/\n.laoban/results/\n');
    await put('.laobanKeep','/.laoban/laoban.yaml\n');
    await put('.laoban/laoban.yaml',JSON.stringify({name:'@test/project',scripts:{check:{description:'Verify',script:verificationScript?'global:node verify.cjs':'global:node -e "console.log(\'DELIVERY-CHECK\');process.exit('+ (fail?"require('node:fs').readFileSync('source.txt','utf8').trim()==='fixed'?0:7":'0')+')"' }}}));
    await put('.laoban/config.yaml',JSON.stringify({patches:{directory:incoming,gitHistoryDepth:1}}));
    await put('modules/a/module.laoban.yaml',JSON.stringify({name:'a'}));await put('source.txt','original\n');await put('other.txt','original\n');
    if(verificationScript)await put('verify.cjs',verificationScript(temp));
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
    return {temp,root,incoming,git,put,sha,make,run,ok,bad};
}
test('receive commits before verification, advances thread, finds older integrated change',async t=>{
    const f=await fixture(t),before=f.sha();
    await f.make();f.git('config','tag.gpgSign','true');
    assert.match(await f.ok('status'),/NEW  one-patch\.zip/);assert.equal(f.git('status','--porcelain'),'');
    const output=await f.ok('receive'),committed=f.sha();
    assert.match(output,/DELIVERY-CHECK/);assert.match(output,/check PASSED/);assert.match(output,/Receiving one-patch\.zip\nCommit: fix: verified change/);assert.doesNotMatch(output,/Package valid|Project:|Previous base:/);
    assert.ok(output.indexOf('Committed '+committed)<output.indexOf('DELIVERY-CHECK'));
    assert.notEqual(committed,before);assert.equal(f.git('cat-file','-t','laoban/thread/review'),'commit');assert.equal(f.git('rev-parse','laoban/thread/review'),committed);
    assert.match(f.git('log','-1','--format=%B'),/Development-Thread: review\nChange-Id: first\nChange-Attempt: 1/);
    assert.equal(f.git('status','--porcelain'),'');
    const threads=JSON.parse(await f.ok('threads','--json'));assert.deepEqual(threads[0].check,{revision:committed,state:'passed'});
    await f.make('two-patch.zip',{thread:{id:'migration',title:'Migration'},change:{id:'second',attempt:1}},'other.txt','next\n');
    await f.ok('receive');assert.equal(f.git('rev-parse','laoban/thread/review'),committed);
    assert.equal(f.git('rev-parse','laoban/thread/migration'),f.sha());
    assert.match(await f.ok('thread','review'),/other.txt/);
    assert.equal(JSON.parse(await f.ok('status','--json')).pending,null);
    assert.match(await f.ok('status','--all'),/COMMITTED  one-patch\.zip/);
    assert.match(await f.ok('receive'),/No actionable/);
});
test('failed check retains commit and thread marker and accepts a fail-forward delivery',async t=>{
    const f=await fixture(t,{fail:true}),before=f.sha();await f.make();
    await mkdir(join(f.root,'.laoban','sessions','unrelated-old-session'),{recursive:true});
    await writeFile(join(f.root,'.laoban','sessions','unrelated-old-session','private.txt'),'not this run');
    const failed=await f.bad('receive'),committed=f.sha();assert.match(failed.stdout,/check FAILED/);assert.match(failed.stdout,/AI handover ZIP:/);
    const archive=(await readdir(f.root)).find(n=>n.startsWith('review-')&&n.endsWith('.zip'));assert.ok(archive);
    const handover=decodeArchive(await readFile(join(f.root,archive)));
    const note=new TextDecoder().decode(handover.find(e=>e.path==='.laoban/handover/FOR_AI.md').bytes);
    assert.match(note,/Fix forward with a new change ID/);assert.match(note,new RegExp(committed));
    assert.ok(handover.some(e=>e.path.startsWith('.laoban/handover/sessions/')&&e.path.endsWith('result.json')));
    assert.ok(!handover.some(e=>e.path.includes('unrelated-old-session')));
    assert.equal(JSON.parse(new TextDecoder().decode(handover.find(e=>e.path==='.laoban/review.json').bytes)).commitSha,committed);
    assert.notEqual(committed,before);assert.equal(f.git('rev-parse','laoban/thread/review'),committed);
    assert.equal(f.git('status','--porcelain'),'');assert.equal(JSON.parse(await f.ok('status','--json')).pending,null);
    assert.deepEqual(JSON.parse(await f.ok('threads','--json'))[0].check,{revision:committed,state:'failed'});
    assert.match(await f.ok('status'),/HEAD check: FAILED/);
    await f.bad('verify');assert.equal(f.sha(),committed);
    await f.make('fix.zip',{change:{id:'follow-up',attempt:1}},'source.txt','fixed\n');
    await f.ok('receive');assert.notEqual(f.sha(),committed);assert.equal(f.git('rev-parse','laoban/thread/review'),f.sha());
    assert.deepEqual(JSON.parse(await f.ok('threads','--json'))[0].check,{revision:f.sha(),state:'passed'});
    assert.equal(f.git('rev-parse','HEAD^'),committed);
});
test('conflict leaves tree alone, creates revision-identified archive; wrong project and dirty tree refused',async t=>{
    const f=await fixture(t);const file=await f.make();
    await f.make('wrong-patch.zip',{project:'@wrong/project',change:{id:'wrong',attempt:1}});
    assert.doesNotMatch(await f.ok('status'),/WRONG-PROJECT/);assert.match(await f.ok('status','--all'),/WRONG-PROJECT/);
    assert.match((await f.bad('receive','--file',join(f.incoming,'wrong-patch.zip'))).stdout,/WRONG-PROJECT/);
    await f.put('other.txt','human\n');assert.match((await f.bad('receive','--file',file)).stderr,/not clean/);
    f.git('restore','--','other.txt');
    await f.put('source.txt','intervening\n');f.git('add','source.txt');f.git('commit','-qm','other change');
    const sha=f.sha(),r=await f.bad('receive','--file',file,'--full');
    assert.match(r.stdout,/Request rebase: review\/first/);assert.match(r.stdout,new RegExp(sha));assert.equal(f.git('status','--porcelain'),'');
    const archive=(await readdir(f.root)).find(n=>n.startsWith('review-')&&n.endsWith('.zip'));assert.ok(archive);
    const entries=decodeArchive(await readFile(join(f.root,archive))),meta=JSON.parse(new TextDecoder().decode(entries.find(e=>e.path==='.laoban/review.json').bytes));
    assert.equal(meta.commitSha,sha);assert.equal(meta.dirty,false);assert.ok(entries.some(e=>e.path==='.laoban/handover/change.patch'));assert.equal(await readFile(join(f.root,'source.txt'),'utf8'),'intervening\n');
});
test('newest outstanding delivery wins; superseded attempts and other projects are ignored',async t=>{
    const f=await fixture(t);const old=await f.make('first-patch.zip');
    const latest=await f.make('second-patch.zip',{change:{id:'first',attempt:2}});
    const independent=await f.make('independent-patch.zip',{change:{id:'independent',attempt:1}},'other.txt');
    for(const [path,n] of [[old,3],[latest,2],[independent,4]])await utimes(path,n,n);
    assert.match(await f.ok('status','--all'),/SUPERSEDED  first-patch\.zip/);
    await f.ok('receive');assert.match(f.git('log','-1','--format=%B'),/Change-Id: independent/);
    await f.ok('receive');assert.match(f.git('log','-1','--format=%B'),/Change-Attempt: 2/);
    assert.equal(f.git('status','--porcelain'),'');
});
test('newest conflicting delivery produces rebase request instead of integrating an older applicable one',async t=>{
    const f=await fixture(t);const older=await f.make('older.zip',{change:{id:'older',attempt:1}},'other.txt');const newer=await f.make('newer.zip');
    await utimes(older,1,1);await utimes(newer,2,2);
    await f.put('source.txt','changed elsewhere\n');f.git('add','.');f.git('commit','-qm','intervening');const sha=f.sha();
    const r=await f.bad('receive');assert.match(r.stdout,/Request rebase: review\/first/);assert.match(r.stdout,/increment attempt to 2/);assert.doesNotMatch(r.stdout,/Applicability errors|Current Git SHA|Package valid/);assert.match(r.stdout,/Receiving newer\.zip\nCommit: fix: verified change/);
    assert.equal(f.sha(),sha);assert.equal(f.git('status','--porcelain'),'');
});
test('retry recovers exact committed delivery if the thread tag update was interrupted',async t=>{
    const f=await fixture(t);await f.make();f.git('tag','laoban/thread',f.sha());
    const failure=await f.bad('receive');assert.match(failure.stderr,/cannot lock ref|exists/);
    const committed=f.sha();assert.equal(f.git('status','--porcelain'),'');assert.doesNotMatch(failure.stdout,/DELIVERY-CHECK/);
    f.git('tag','-d','laoban/thread');await f.ok('receive');
    assert.equal(f.sha(),committed);assert.equal(f.git('rev-parse','laoban/thread/review'),committed);
    assert.deepEqual(JSON.parse(await f.ok('threads','--json'))[0].check,{revision:committed,state:'passed'});
});
test('thread registry starts, closes, refuses and reopens threads independently of Git branches',async t=>{
    const f=await fixture(t),before=f.sha();
    await f.ok('thread','start','review','--title','Review thread');
    assert.deepEqual(JSON.parse(await f.ok('threads','--json')),[{id:'review',title:'Review thread',state:'active'}]);
    await f.ok('thread','close','review');const file=await f.make();
    assert.match(await f.ok('status'),/CLOSED-THREAD/);await f.bad('receive','--file',file);assert.equal(f.sha(),before);
    await f.ok('thread','reopen','review');assert.match(await f.ok('receive','--full'),/Known active thread/);
    const thread=JSON.parse(await f.ok('threads','--json'))[0];assert.equal(thread.title,'Review thread');assert.equal(thread.revision,f.sha());
    await f.ok('thread','close','review');assert.equal(f.git('rev-parse','laoban/thread/review'),f.sha());
});
test('interrupted uncommitted delivery still refuses unrelated staged edits and discard',async t=>{
    const f=await fixture(t),before=f.sha();await f.make();
    // Force Git commit to fail after staging the delivery, without a platform-specific hook.
    const {nativeDeliveryAccess,gitProjectRoot}=createRequire(import.meta.url)('@laoban/node-git');
    const access=nativeDeliveryAccess(gitProjectRoot);
    const failure=await runCli(f.root,['patch','receive'],{patchAccess:{...access,commit:async()=>{throw Error('commit interrupted');}}});assert.notEqual(failure.status,0);
    await f.put('other.txt','human\n');f.git('add','other.txt');assert.match((await f.bad('receive')).stderr,/no longer matches/);assert.match((await f.bad('discard')).stderr,/no longer matches/);
    f.git('restore','--source=HEAD','--staged','--worktree','other.txt');await f.ok('discard');assert.equal(f.sha(),before);assert.equal(f.git('status','--porcelain'),'');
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
    const output=await f.ok('status');assert.match(output,/NEW  ordinary-delivery\.zip/);assert.doesNotMatch(output,/INVALID|huge|old/);
    assert.match(await f.ok('status','--file',old),/NEW  old-patch\.zip/);
    assert.match(await f.ok('status','--file',notNamed),/NEW  ordinary-delivery\.zip/);
    assert.match(await f.ok('status','--file',irrelevant),/INVALID/);
    await f.ok('receive');assert.match(f.git('log','-1','--format=%B'),/Change-Id: not-named/);assert.equal(f.git('status','--porcelain'),'');
});

test('recognised but malformed delivery is diagnosed, and ignored archives do not block receive',async t=>{
    const f=await fixture(t);await f.make();
    await writeFile(join(f.incoming,'broken-patch.zip'),await encodeArchive([{path:'change.yaml',bytes:bytes('not a manifest'),modifiedAt:new Date(2000,0,1)}]));
    await writeFile(join(f.incoming,'normal-patch.zip'),'irrelevant');
    const output=await f.ok('status');assert.match(output,/INVALID.*broken-patch.zip/);assert.doesNotMatch(output,/normal-patch.zip/);
    await f.ok('receive');
    assert.doesNotMatch(await f.ok('status'),/COMMITTED/);
    assert.match(await f.ok('status','--all'),/COMMITTED  one-patch\.zip/);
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


test('two different payloads claiming the same attempt are refused unless explicitly selected',async t=>{
    const f=await fixture(t),before=f.sha();await f.make('one.zip');const other=await f.make('two.zip',{},'other.txt');
    assert.match((await f.bad('receive')).stderr,/same change and attempt/);assert.equal(f.sha(),before);assert.equal(f.git('status','--porcelain'),'');
    await f.ok('receive','--file',other);assert.notEqual(f.sha(),before);
});


test('manual commit is identified by stable patch ID even with a different commit message',async t=>{
    const f=await fixture(t);const file=await f.make('legacy.zip');
    await f.put('source.txt','changed\n');f.git('add','source.txt');f.git('commit','-qm','refactor: manually integrated');const committed=f.sha();
    const status=JSON.parse(await f.ok('status','--json'));assert.equal(status.deliveries[0].state,'already-applied');
    assert.deepEqual(status.deliveries[0].matchedCommit,{revision:committed,subject:'refactor: manually integrated',evidence:'patch-id'});
    const output=await f.ok('receive');assert.match(output,/ALREADY APPLIED  legacy\.zip\n  Commit: fix: verified change/);assert.match(output,new RegExp(committed.slice(0,12)));
    assert.equal(f.sha(),committed);assert.ok(!(await readdir(f.root)).some(x=>x.startsWith('review-')));
});
test('same recent subject is a clearly qualified legacy diagnosis, not confirmed integration',async t=>{
    const f=await fixture(t);await f.make('rebased-manual.zip');
    await f.put('source.txt','changed, with a manual adaptation\n');f.git('add','source.txt');f.git('commit','-qm','refactor(architecture): verified change');const committed=f.sha();
    const status=JSON.parse(await f.ok('status','--json'));assert.equal(status.deliveries[0].state,'likely-applied');assert.equal(status.deliveries[0].matchedCommit.evidence,'subject');
    const output=await f.ok('receive');assert.match(output,/LIKELY ALREADY APPLIED/);assert.match(output,/subject match; not proven/);assert.equal(f.sha(),committed);
    // Matching subject alone must not prevent a clean, distinct patch.
    await f.make('another.zip',{change:{id:'another',attempt:1}},'other.txt','new\n');
    await f.ok('receive');assert.notEqual(f.sha(),committed);assert.equal(await readFile(join(f.root,'other.txt'),'utf8'),'new\n');
});
test('legacy diagnosis is restricted to configured recent history',async t=>{
    const f=await fixture(t);await f.make('older.zip');await f.put('source.txt','manual adaptation\n');f.git('add','source.txt');f.git('commit','-qm','fix: verified change');
    await f.put('other.txt','another change\n');f.git('add','other.txt');f.git('commit','-qm','unrelated');
    const rows=JSON.parse(await f.ok('status','--json')).deliveries;assert.equal(rows[0].state,'conflict');
});

// A file handshake, rather than timing guesses, ensures that the first check
// is genuinely in flight when the second delivery commits and verifies.
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function waitForFile(path){
    const deadline=Date.now()+30000;
    for(;;){
        try{return JSON.parse(await readFile(path,'utf8'));}catch(e){if(e.code!=='ENOENT'&&!(e instanceof SyntaxError))throw e;}
        if(Date.now()>deadline)throw Error('Timed out waiting for '+path);
        await pause(25);
    }
}
test('a second delivery commits and verifies while the first check is blocked; older failure cannot overwrite newer success',async t=>{
    const f=await fixture(t,{verificationScript:temp=>`
        const fs=require('node:fs'), {execFileSync}=require('node:child_process'),path=require('node:path');
        const shared=${JSON.stringify(temp)};
        const first=fs.readFileSync('other.txt','utf8')==='original\\n';
        const read=()=>({source:fs.readFileSync('source.txt','utf8'),other:fs.readFileSync('other.txt','utf8'),
            revision:execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim(),cwd:process.cwd(),
            config:JSON.parse(fs.readFileSync('.laoban/config.yaml','utf8')).patches.gitHistoryDepth});
        const before=read();fs.writeFileSync(path.join(shared,first?'first-started':'second-started'),JSON.stringify(before));
        if(!first)process.exit(0);
        const deadline=Date.now()+45000;
        const timer=setInterval(()=>{
            if(Date.now()>deadline){clearInterval(timer);process.exit(99);}
            if(!fs.existsSync(path.join(shared,'release')))return;
            clearInterval(timer);fs.writeFileSync(path.join(shared,'first-finished'),JSON.stringify(read()));process.exit(7);
        },25);
    `});
    const one=await f.make('one.zip');
    const first=f.run('receive','--file',one);
    try{
        const started=await waitForFile(join(f.temp,'first-started')),revision1=f.sha();
        assert.equal(started.revision,revision1);assert.equal(started.cwd,f.root);assert.equal(started.config,1);
        assert.equal(started.source,'changed\n');assert.equal(started.other,'original\n');
        await assert.rejects(access(join(f.root,'.git','laoban-delivery.lock')),e=>e.code==='ENOENT');
        assert.match(await f.ok('status'),/HEAD check: PENDING/);
        const two=await f.make('two.zip',{change:{id:'second',attempt:1}},'other.txt','next\n');
        await f.ok('receive','--file',two);
        const second=await waitForFile(join(f.temp,'second-started')),revision2=f.sha();
        assert.notEqual(revision2,revision1);assert.equal(second.revision,revision2);
        assert.equal(second.cwd,started.cwd);assert.equal(second.other,'next\n');assert.equal(second.source,'changed\n');
        assert.equal(f.git('rev-parse','HEAD^'),revision1);
        assert.deepEqual(JSON.parse(await f.ok('threads','--json'))[0].check,{revision:revision2,state:'passed'});
        assert.equal(f.git('status','--porcelain'),'');
        await writeFile(join(f.temp,'release'),'');
        const result=await first;assert.notEqual(result.status,0,result.stdout);assert.match(result.stdout,/check FAILED/);
        assert.deepEqual(await waitForFile(join(f.temp,'first-finished')),{...started,other:'next\n',revision:revision2});
        assert.match(result.stdout,/result is not proof for a single revision/);
        assert.deepEqual(JSON.parse(await f.ok('threads','--json'))[0].check,{revision:revision2,state:'passed'});
        assert.equal(f.git('rev-parse','laoban/thread/review'),revision2);
        assert.equal((await readdir(join(f.root,'.laoban','sessions'))).length,2);
        assert.equal(JSON.parse(await readFile(join(f.root,'.git','laoban-check-'+revision1+'.json'),'utf8')).state,'inconclusive');
        assert.equal(JSON.parse(await readFile(join(f.root,'.git','laoban-check-'+revision2+'.json'),'utf8')).state,'passed');
        assert.equal(f.git('worktree','list','--porcelain').split('worktree ').length-1,1);
    }finally{await writeFile(join(f.temp,'release'),'');await first;}
});
test('concurrent receives wait briefly for the actual Git transaction and refresh HEAD under lock',async t=>{
    const f=await fixture(t),one=await f.make('one.zip'),two=await f.make('two.zip',{thread:{id:'other',title:'Other'},change:{id:'second',attempt:1}},'other.txt','next\n');
    const {nativeDeliveryAccess,gitProjectRoot}=createRequire(import.meta.url)('@laoban/node-git');
    const adapter=nativeDeliveryAccess(gitProjectRoot);
    let release,entered;const gate=new Promise(r=>release=r),started=new Promise(r=>entered=r);
    const first=runCli(f.root,['patch','receive','--file',one],{patchAccess:{...adapter,commit:async(...args)=>{entered();await gate;return adapter.commit(...args);}}});
    await started;
    const second=f.run('receive','--file',two);
    try{await pause(150);assert.equal(f.git('log','-1','--format=%s'),'initial');}
    finally{release();}
    const [r1,r2]=await Promise.all([first,second]);
    assert.equal(r1.status,0,r1.stderr);assert.equal(r2.status,0,r2.stderr);
    assert.equal(f.git('rev-list','--count','HEAD'),'3');
    assert.equal(f.git('status','--porcelain'),'');
    assert.equal((JSON.parse(await f.ok('threads','--json'))).filter(x=>x.check.state==='passed').length,2);
});
test('conflict archive uses the live tree outside the transaction lock',async t=>{
    const f=await fixture(t),bad=await f.make('bad.zip');
    await f.put('source.txt','intervening\n');f.git('add','.');f.git('commit','-qm','intervening');
    const revision=f.sha(),next=await f.make('next.zip',{change:{id:'next',attempt:1}},'other.txt','next\n');
    const {nativeCommandServices}=createRequire(import.meta.url)('../src/commands');
    const native=nativeCommandServices(()=>{},()=>{});
    let release,entered;const gate=new Promise(r=>release=r),started=new Promise(r=>entered=r);
    const first=runCli(f.root,['patch','receive','--file',bad],{rebaseArchive:async(...args)=>{entered();await gate;return native.rebaseArchive(...args);}});
    await started;
    try{await f.ok('receive','--file',next);assert.notEqual(f.sha(),revision);}
    finally{release();}
    const conflict=await first;assert.notEqual(conflict.status,0);assert.match(conflict.stdout,/REBASE REQUIRED/);
    const file=(await readdir(f.root)).find(x=>x.startsWith('review-')&&x.endsWith('.zip'));
    const entries=decodeArchive(await readFile(join(f.root,file)));
    const meta=JSON.parse(new TextDecoder().decode(entries.find(x=>x.path==='.laoban/review.json').bytes));
    assert.equal(meta.commitSha,f.sha());assert.equal(meta.dirty,false);
    assert.equal(new TextDecoder().decode(entries.find(x=>x.path==='other.txt').bytes),'next\n');
    assert.match(new TextDecoder().decode(entries.find(x=>x.path==='.laoban/handover/FOR_AI.md').bytes),new RegExp(revision));
});

test('receive holds lock only through applicability/apply/commit, then uses the existing check on the original directory even with pnpm lockfile',async t=>{
    const f=await fixture(t),stages=[];
    await f.put('pnpm-lock.yaml','lockfileVersion: "9.0"\n');
    f.git('add','pnpm-lock.yaml');f.git('commit','-qm','pnpm workspace baseline');
    const file=await f.make();
    const require=createRequire(import.meta.url);
    const {nativeCommandServices}=require('../src/commands');
    const {nativeDeliveryAccess,gitProjectRoot}=require('@laoban/node-git');
    const adapter=nativeDeliveryAccess(gitProjectRoot);
    const native=nativeCommandServices(()=>{},()=>{});
    const original=native.executors.executors.get('shell'),calls=[];
    const executors={...native.executors,executors:new Map(native.executors.executors)};
    executors.executors.set('shell',async(request,sink)=>{
        calls.push({directory:request.directory,command:request.command});
        await assert.rejects(access(join(f.root,'.git','laoban-delivery.lock')),e=>e.code==='ENOENT');
        assert.notEqual(f.sha(),before);assert.match(f.git('log','-1','--format=%B'),/Change-Id: first/);
        stages.push('check');
        return original(request,sink);
    });
    const before=f.sha(),locked=()=>access(join(f.root,'.git','laoban-delivery.lock'));
    const result=await runCli(f.root,['patch','receive','--file',file],{executors,patchAccess:{...adapter,
        applyCheck:async(...args)=>{await locked();stages.push('applicability');return adapter.applyCheck(...args);},
        apply:async(...args)=>{await locked();stages.push('apply');return adapter.apply(...args);},
        commit:async(...args)=>{await locked();stages.push('commit');return adapter.commit(...args);}
    }});
    assert.equal(result.status,0,result.stderr+'\n'+result.stdout);
    assert.deepEqual(stages,['applicability','apply','commit','check']);
    assert.equal(calls.length,1);assert.match(calls[0].command,/DELIVERY-CHECK/);
    // The command port normalises separators; Windows may spell the same directory differently.
    assert.equal(await realpath(calls[0].directory),await realpath(f.root));
    assert.equal(f.git('worktree','list','--porcelain').split('worktree ').length-1,1);
    assert.equal(f.git('status','--porcelain'),'');
});

test('normal check can change a tracked file without a hidden checkout or rollback',async t=>{
    const f=await fixture(t,{verificationScript:()=>`require('node:fs').writeFileSync('other.txt','normal check modification');`});
    await f.make();
    const result=await f.ok('receive');
    assert.match(result,/check PASSED/);
    assert.equal(await readFile(join(f.root,'other.txt'),'utf8'),'normal check modification');
    assert.match(f.git('status','--porcelain'),/other.txt/);
    assert.match(f.git('log','-1','--format=%B'),/Change-Id: first/);
});
