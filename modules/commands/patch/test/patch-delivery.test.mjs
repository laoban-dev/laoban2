import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {execFileSync} from 'node:child_process';
import {mkdtemp,mkdir,writeFile,readFile,rm,readdir,utimes,truncate,access} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {runCli} from '../test-support/cli-fixture.mjs';
import {deliveryFixture} from '../test-support/delivery-fixture.mjs';
const fixture=(t,options)=>deliveryFixture(runCli,t,options);
const bytes=s=>new TextEncoder().encode(s);
const {encodeArchive,decodeArchive}=createRequire(import.meta.url)('@laoban/zip-io');

test('receive commits before verification, advances thread, finds older integrated change',async t=>{
    const f=await fixture(t),before=f.sha();
    await f.make();f.git('config','tag.gpgSign','true');
    assert.match(await f.ok('inbox'),/NEW  one-patch\.zip/);assert.equal(f.git('status','--porcelain'),'');
    const output=await f.ok('receive'),committed=f.sha();
    assert.match(output,/DELIVERY-CHECK/);assert.match(output,/check PASSED/);assert.match(output,/Receiving one-patch\.zip\nCommit: fix: verified change/);assert.doesNotMatch(output,/Package valid|Project:|Previous base:/);
    assert.ok(output.indexOf('Committed '+committed)<output.indexOf('DELIVERY-CHECK'));
    assert.match(output,/check PASSED\.\nPatch: one-patch\.zip\nCommit: fix: verified change\n$/);
    assert.notEqual(committed,before);assert.equal(f.git('cat-file','-t','laoban/thread/review'),'commit');assert.equal(f.git('rev-parse','laoban/thread/review'),committed);
    assert.match(f.git('log','-1','--format=%B'),/Development-Thread: review\nChange-Id: first\nChange-Attempt: 1/);
    assert.equal(f.git('status','--porcelain'),'');
    const threads=JSON.parse(await f.ok('threads','--json'));assert.deepEqual(threads[0].check,{revision:committed,state:'passed'});
    await f.make('two-patch.zip',{thread:{id:'migration',title:'Migration'},change:{id:'second',attempt:1}},'other.txt','next\n');
    await f.ok('receive');assert.equal(f.git('rev-parse','laoban/thread/review'),committed);
    assert.equal(f.git('rev-parse','laoban/thread/migration'),f.sha());
    assert.match(await f.ok('thread','review'),/other.txt/);
    assert.equal(JSON.parse(await f.ok('inbox','--json')).pending,null);
    assert.match(await f.ok('inbox','--all'),/COMMITTED  one-patch\.zip/);
    assert.match(await f.ok('receive'),/No actionable/);
});
test('newest outstanding delivery wins; superseded attempts and other projects are ignored',async t=>{
    const f=await fixture(t);const old=await f.make('first-patch.zip');
    const latest=await f.make('second-patch.zip',{change:{id:'first',attempt:2}});
    const independent=await f.make('independent-patch.zip',{change:{id:'independent',attempt:1}},'other.txt');
    for(const [path,n] of [[old,3],[latest,2],[independent,4]])await utimes(path,n,n);
    assert.match(await f.ok('inbox','--all'),/SUPERSEDED  first-patch\.zip/);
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
    const interrupted=JSON.parse(await f.ok('status','--all','--json')).rows[0];
    assert.equal(interrupted.revision,committed);assert.equal(interrupted.patchCheck,true);assert.equal(interrupted.check,null);
    f.git('tag','-d','laoban/thread');await f.ok('receive');
    assert.equal(f.sha(),committed);assert.equal(f.git('rev-parse','laoban/thread/review'),committed);
    assert.deepEqual(JSON.parse(await f.ok('threads','--json'))[0].check,{revision:committed,state:'passed'});
});
test('thread registry starts, closes, refuses and reopens threads independently of Git branches',async t=>{
    const f=await fixture(t),before=f.sha();
    await f.ok('thread','start','review','--title','Review thread');
    assert.deepEqual(JSON.parse(await f.ok('threads','--json')),[{id:'review',title:'Review thread',state:'active',attention:[],summary:'no deliveries yet'}]);
    await f.ok('thread','close','review');const file=await f.make();
    assert.match(await f.ok('inbox'),/CLOSED-THREAD/);await f.bad('receive','--file',file);assert.equal(f.sha(),before);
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
    const result=JSON.parse(await f.ok('inbox','--json'));
    assert.deepEqual(result.deliveries.map(d=>d.manifest.change.id),['not-named','newest','current']);
    const output=await f.ok('inbox');assert.match(output,/NEW  ordinary-delivery\.zip/);assert.doesNotMatch(output,/INVALID|huge|old/);
    assert.match(await f.ok('inbox','--file',old),/NEW  old-patch\.zip/);
    assert.match(await f.ok('inbox','--file',notNamed),/NEW  ordinary-delivery\.zip/);
    assert.match(await f.ok('inbox','--file',irrelevant),/INVALID/);
    await f.ok('receive');assert.match(f.git('log','-1','--format=%B'),/Change-Id: not-named/);assert.equal(f.git('status','--porcelain'),'');
});

test('recognised but malformed delivery is diagnosed, and ignored archives do not block receive',async t=>{
    const f=await fixture(t);await f.make();
    await writeFile(join(f.incoming,'broken-patch.zip'),await encodeArchive([{path:'change.yaml',bytes:bytes('not a manifest'),modifiedAt:new Date(2000,0,1)}]));
    await writeFile(join(f.incoming,'normal-patch.zip'),'irrelevant');
    const output=await f.ok('inbox');assert.match(output,/INVALID.*broken-patch.zip/);assert.doesNotMatch(output,/normal-patch.zip/);
    await f.ok('receive');
    assert.doesNotMatch(await f.ok('inbox'),/COMMITTED/);
    assert.match(await f.ok('inbox','--all'),/COMMITTED  one-patch\.zip/);
});


test('unrelated ZIP inbox avoids expensive Git status and history acquisition',async t=>{
    const f=await fixture(t);
    await writeFile(join(f.incoming,'holiday.zip'),'irrelevant');
    await f.make('other-project.zip',{project:'@other/project'});
    const {nativeDeliveryAccess,gitProjectRoot}=createRequire(import.meta.url)('@laoban/node-git');
    const access=nativeDeliveryAccess(gitProjectRoot);
    const unexpected=()=>{throw Error('Unnecessary Git acquisition');};
    const result=await runCli(f.root,['patch','inbox','--json'],{patchAccess:{...access,status:unexpected,recent:unexpected,history:unexpected}});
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
    const status=JSON.parse(await f.ok('inbox','--json'));assert.equal(status.deliveries[0].state,'already-applied');
    assert.deepEqual(status.deliveries[0].matchedCommit,{revision:committed,subject:'refactor: manually integrated',evidence:'patch-id'});
    const output=await f.ok('receive');assert.match(output,/ALREADY APPLIED  legacy\.zip\n  Commit: fix: verified change/);assert.match(output,new RegExp(committed.slice(0,12)));
    assert.equal(f.sha(),committed);assert.ok(!(await readdir(f.root)).some(x=>x.startsWith('review-')));
});
test('same recent subject is a clearly qualified legacy diagnosis, not confirmed integration',async t=>{
    const f=await fixture(t);await f.make('rebased-manual.zip');
    await f.put('source.txt','changed, with a manual adaptation\n');f.git('add','source.txt');f.git('commit','-qm','refactor(architecture): verified change');const committed=f.sha();
    const status=JSON.parse(await f.ok('inbox','--json'));assert.equal(status.deliveries[0].state,'likely-applied');assert.equal(status.deliveries[0].matchedCommit.evidence,'subject');
    const output=await f.ok('receive');assert.match(output,/LIKELY ALREADY APPLIED/);assert.match(output,/subject match; not proven/);assert.equal(f.sha(),committed);
    // Matching subject alone must not prevent a clean, distinct patch.
    await f.make('another.zip',{change:{id:'another',attempt:1}},'other.txt','new\n');
    await f.ok('receive');assert.notEqual(f.sha(),committed);assert.equal(await readFile(join(f.root,'other.txt'),'utf8'),'new\n');
});
test('legacy diagnosis is restricted to configured recent history',async t=>{
    const f=await fixture(t);await f.make('older.zip');await f.put('source.txt','manual adaptation\n');f.git('add','source.txt');f.git('commit','-qm','fix: verified change');
    await f.put('other.txt','another change\n');f.git('add','other.txt');f.git('commit','-qm','unrelated');
    const rows=JSON.parse(await f.ok('inbox','--json')).deliveries;assert.equal(rows[0].state,'conflict');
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
        assert.match(await f.ok('inbox'),/HEAD check: PENDING/);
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
        const failurePath=result.stdout.match(/^Failure report: (.+)$/m)?.[1]?.trim();
        assert.ok(failurePath);const failureReport=await readFile(failurePath,'utf8');
        assert.match(failureReport,/HEAD changed/);assert.ok(failureReport.includes(revision1));assert.ok(failureReport.includes(revision2));
        assert.deepEqual(JSON.parse(await f.ok('threads','--json'))[0].check,{revision:revision2,state:'passed'});
        assert.equal(f.git('rev-parse','laoban/thread/review'),revision2);
        assert.equal((await readdir(join(f.root,'.laoban','sessions'))).length,2);
        const rows=JSON.parse(await f.ok('status','--all','--json')).rows;
        assert.equal(rows.length,2);
        assert.equal(rows[0].revision,revision2);assert.equal(rows[0].check,true);assert.equal(rows[0].headMoved,false);
        assert.equal(rows[1].revision,revision1);assert.equal(rows[1].check,false);assert.equal(rows[1].headMoved,true);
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
    const threads=JSON.parse(await f.ok('threads','--json'));
    // The Git operations are serialised, but the checks are intentionally not.
    // A fast second commit can make the first check inconclusive.
    assert.equal(threads.find(x=>x.id==='other').check.state,'passed');
    assert.equal(threads.find(x=>x.id==='review').check.state,
        r1.stdout.includes('HEAD changed before/during check')?'inconclusive':'passed');
});


test('verify of a legacy receipt identifies the downloaded patch when its exact commit matches',async t=>{
    const f=await fixture(t);await f.make('older-receipt.zip');await f.ok('receive');
    const registry=join(f.root,'.git','laoban-threads.json');
    const records=JSON.parse(await readFile(registry,'utf8'));
    delete records.threads[0].deliveryFile;await writeFile(registry,JSON.stringify(records));
    assert.match(await f.ok('verify'),/Patch: older-receipt\.zip\nCommit: fix: verified change\n$/);
    await rm(join(f.incoming,'older-receipt.zip'));
    assert.match(await f.ok('verify'),/Patch: Unknown \(original delivery not available\)\nCommit: fix: verified change\n$/);
});


test('failed check is recorded against its retained commit and verify is a separate session',async t=>{
    const f=await fixture(t,{fail:true});await f.make('failed.zip');await f.bad('receive');
    const revision=f.sha();await f.bad('verify');
    const rows=JSON.parse(await f.ok('status','--failed','--json')).rows;
    assert.equal(rows.length,2);
    assert.equal(rows[1].filename,'failed.zip');assert.equal(rows[1].revision,revision);assert.equal(rows[1].patchCheck,true);assert.equal(rows[1].check,false);
    assert.equal(rows[0].filename,'failed.zip');assert.equal(rows[0].revision,revision);assert.equal(rows[0].patchCheck,null);assert.equal(rows[0].check,false);
    assert.match(rows[0].session,/-patch-verify$/);assert.match(rows[1].session,/-patch-receive$/);
    assert.equal(f.sha(),revision);
});


test('committed supersession is recognised from recent and older Git history even without replacement ZIP',async t=>{
    const f=await fixture(t);
    const original=await f.make('original.zip');
    const laterAttempt=await f.make('original-v2.zip',{change:{id:'first',attempt:2}});
    const stillApplicable=await f.make('applicable.zip',{change:{id:'applicable',attempt:1}},'other.txt','still applicable\n');
    const sameIdOtherThread=await f.make('other-thread.zip',{thread:{id:'another',title:'Another'}},'other.txt','other thread\n');
    const replacement=await f.make('replacement.zip',{thread:{id:'combined',title:'Combined'},change:{id:'replacement',attempt:1},supersedes:['review/first','review/applicable']},'source.txt','combined\n');
    const before=JSON.parse(await f.ok('inbox','--all','--json')).deliveries;
    assert.equal(before.find(r=>r.path===laterAttempt).state,'new');
    assert.equal(before.find(r=>r.path===stillApplicable).state,'new');
    await f.ok('receive','--file',replacement);const committed=f.sha();
    assert.match(f.git('log','-1','--format=%B'),/Supersedes: review\/applicable\nSupersedes: review\/first/);
    const assertSuperseded=async()=>{
        const rows=JSON.parse(await f.ok('inbox','--all','--json')).deliveries;
        for(const path of [original,laterAttempt,stillApplicable]){
            const row=rows.find(r=>r.path===path);
            assert.equal(row.state,'superseded');
            assert.deepEqual(row.matchedCommit,{revision:committed,subject:'fix: verified change',evidence:'supersedes'});
        }
        assert.equal(rows.find(r=>r.path===sameIdOtherThread).state,'new');
        assert.doesNotMatch(await f.ok('inbox'),/original.zip|original-v2.zip|applicable.zip/);
    };
    await assertSuperseded();
    await rm(replacement); // Git, not the inbox, is the durable source of truth.
    await f.put('new-human-file.txt','intervening\n');f.git('add','new-human-file.txt');f.git('commit','-qm','human change');
    await assertSuperseded();const head=f.sha();
    const output=await f.ok('receive','--file',original);
    assert.match(output,/SUPERSEDED  original.zip/);assert.match(output,new RegExp(committed.slice(0,12)));
    assert.doesNotMatch(output,/REBASE REQUIRED|Running laoban check/);assert.equal(f.sha(),head);
    assert.equal((await readdir(f.root)).filter(n=>n.startsWith('review-')).length,0);
    await f.ok('receive','--file',sameIdOtherThread);assert.notEqual(f.sha(),head);
});

test('uncommitted, conflicting or merely mentioned supersession never hides the original',async t=>{
    const f=await fixture(t),original=await f.make('original.zip');
    const replacement=await f.make('conflict.zip',{change:{id:'replacement',attempt:1},supersedes:['review/first']},'other.txt','new\n');
    await f.put('other.txt','locally changed\n');f.git('add','other.txt');
    f.git('commit','-qm','Human note','-m','Supersedes: review/first');
    await f.bad('receive','--file',replacement);
    const rows=JSON.parse(await f.ok('inbox','--all','--json')).deliveries;
    assert.equal(rows.find(r=>r.path===replacement).state,'conflict');
    assert.equal(rows.find(r=>r.path===original).state,'new');
    await f.ok('receive','--file',original);
});

test('a committed replacement supersedes even when verification fails, and recovery preserves the trailers',async t=>{
    const f=await fixture(t,{fail:true}),original=await f.make('old.zip');
    const replacement=await f.make('replacement.zip',{change:{id:'replacement',attempt:1},supersedes:['review/first']});
    const {nativeDeliveryAccess,gitProjectRoot}=createRequire(import.meta.url)('@laoban/node-git');
    const adapter=nativeDeliveryAccess(gitProjectRoot);
    const before=f.sha();
    const interrupted=await runCli(f.root,['patch','receive','--file',replacement],{patchAccess:{...adapter,commit:async()=>{throw Error('interrupted');}}});
    assert.notEqual(interrupted.status,0);assert.equal(f.sha(),before);
    assert.equal(JSON.parse(await f.ok('inbox','--all','--json')).deliveries.find(r=>r.path===original).state,'blocked');
    const failed=await f.bad('receive');assert.match(failed.stdout,/check FAILED/);
    const committed=f.sha();assert.notEqual(committed,before);
    assert.match(f.git('log','-1','--format=%B'),/Supersedes: review\/first/);
    assert.equal(JSON.parse(await f.ok('inbox','--all','--json')).deliveries.find(r=>r.path===original).state,'superseded');
    await f.ok('receive','--file',original);assert.equal(f.sha(),committed);
});

test('different supersedes lists on otherwise identical packages require explicit selection',async t=>{
    const f=await fixture(t),before=f.sha();
    const one=await f.make('one.zip',{supersedes:['review/older']});
    await f.make('two.zip',{supersedes:['review/other']});
    assert.match((await f.bad('receive')).stderr,/same change and attempt/);
    assert.equal(f.sha(),before);
    await f.ok('receive','--file',one);
    assert.match(f.git('log','-1','--format=%B'),/Supersedes: review\/older/);
    assert.doesNotMatch(f.git('log','-1','--format=%B'),/Supersedes: review\/other/);
});
