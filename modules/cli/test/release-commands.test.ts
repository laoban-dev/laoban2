import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,writeFile,mkdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
import {runCli} from '../test-support/cli-fixture';

test('release commands use local Git alone, retain complete messages and copy prompt without writes',async t=>{
    const root=await mkdtemp(join(tmpdir(),'laoban-release-'));t.after(()=>rm(root,{recursive:true,force:true}));
    const git=(...args:string[])=>execFileSync('git',['-C',root,...args],{encoding:'utf8'}).trim();
    const commit=(message:string)=>{git('commit','--allow-empty','-m',message);return git('rev-parse','HEAD');};
    git('init','-q','-b','main');git('config','user.name','Tester');git('config','user.email','test@example.invalid');git('config','commit.gpgSign','false');
    const initial=commit('initial');git('tag','v1.0.0');
    const legacy=commit('fix: older delivery\n\nOld explanation\n\nDevelopment-Thread: test\nChange-Id: old\nChange-Attempt: 1');
    const integrated=commit('feat: new delivery\n\nNew explanation\n\nDevelopment-Thread: test\nChange-Id: new\nChange-Attempt: 1\nPatch-Number: 300\nDelivery-Zip: new.zip');
    git('tag','-a','v2.0.0','-m','Release 2.0.0');git('tag','laoban/thread/test');git('tag','vnot-a-version');
    const manual=commit('docs: manually edited\n\nManual explanation');
    const pending=commit('fix: pending\n\nDevelopment-Thread: test\nChange-Id: pending\nChange-Attempt: 1\nPatch-Number: 301\nDelivery-Zip: pending.zip');
    git('checkout','-qb','maintenance',initial);
    const maintenance=commit('fix: maintenance branch');git('tag','v1.0.1');git('checkout','-q','main');
    await mkdir(join(root,'nested'));await writeFile(join(root,'dirty.txt'),'uncommitted');
    const before=git('status','--porcelain');
    const run=async(...args:string[])=>{
        const result=await runCli(root,['release',...args]);assert.equal(result.status,0,result.stderr);return result.stdout;
    };
    const history=JSON.parse(await run('history','--json'));
    assert.equal(history.releases.length,3);
    assert.equal(history.releases.find((r:{version:string})=>r.version==='1.0.1').reachableFromHead,false);
    assert.deepEqual(JSON.parse(await run('show','1.0.1','--json')).commits.map((c:{revision:string})=>c.revision),[maintenance]);
    assert.equal(history.releases.find((r:{version:string})=>r.version==='2.0.0').revision,integrated);
    const show=JSON.parse(await run('show','2.0.0','--json'));
    assert.equal(show.baseline.revision,initial);
    assert.deepEqual(new Set(show.commits.map((c:{revision:string})=>c.revision)),new Set([legacy,integrated]));
    const changes=JSON.parse(await run('changes','--json','--directory',join(root,'nested')));
    assert.deepEqual(new Set(changes.commits.map((c:{revision:string})=>c.revision)),new Set([manual,pending]));
    assert.equal(changes.dirty,true);
    assert.match(await run('patch','300'),/First ancestral release\(s\): v2.0.0/);
    assert.match(await run('patch','301'),/no containing local release tag/);
    assert.match(await run('patch','999'),/No matching patch number in available Git history/);
    const copied:string[]=[];
    const result=await runCli(root,['release','changes','--since','1.0.0','--prompt','--clip'],{copyToClipboard:async text=>{copied.push(text);}});
    assert.equal(result.status,0,result.stderr);
    assert.deepEqual(copied,[result.stdout]);
    assert.match(result.stdout,/Manual explanation/);
    assert.match(result.stdout,/Old explanation/);
    assert.match(result.stdout,/New explanation/);
    assert.equal(git('status','--porcelain'),before);
    assert.equal(git('rev-parse','HEAD'),pending);
    assert.notEqual((await runCli(root,['release','patch','NaN'])).status,0);
    assert.notEqual((await runCli(root,['release','show','7.0.0'])).status,0);
    assert.match((await runCli(root,['release','changes','--since','1.0.1'])).stderr,/not an ancestor/);
    assert.notEqual((await runCli(root,['release','changes','--json','--prompt'])).status,0);
});

test('shallow repository reports partial evidence rather than known absence',async t=>{
    const root=await mkdtemp(join(tmpdir(),'laoban-release-shallow-'));t.after(()=>rm(root,{recursive:true,force:true}));
    const origin=join(root,'origin'),clone=join(root,'clone');await mkdir(origin);
    const git=(directory:string,...args:string[])=>execFileSync('git',['-C',directory,...args],{encoding:'utf8'}).trim();
    git(origin,'init','-q','-b','main');git(origin,'config','user.name','Tester');git(origin,'config','user.email','test@example.invalid');git(origin,'config','commit.gpgSign','false');
    git(origin,'commit','--allow-empty','-m','previous commit');git(origin,'tag','v1.0.0');
    git(origin,'commit','--allow-empty','-m','latest commit');
    // file: URL forces actual shallow transport rather than a local hardlink.
    const {pathToFileURL}=await import('node:url');
    git(root,'clone','--quiet','--depth','1',pathToFileURL(origin).href,clone);
    const result=await runCli(clone,['release','changes','--json']);
    assert.equal(result.status,0,result.stderr);
    const data=JSON.parse(result.stdout);
    assert.equal(data.complete,false);assert.equal(data.baseline,null);
    assert.equal(data.commits.length,1);
    assert.match((await runCli(clone,['release','patch','300'])).stdout,/Shallow Git history/);
});

test('release commands recover only recorded historical provenance from the repository sessions, without writes',async t=>{
    const root=await mkdtemp(join(tmpdir(),'laoban-release-sessions-'));t.after(()=>rm(root,{recursive:true,force:true}));
    const git=(...args:string[])=>execFileSync('git',['-C',root,...args],{encoding:'utf8'}).trim();
    const commit=(message:string)=>{git('commit','--allow-empty','-m',message);return git('rev-parse','HEAD');};
    git('init','-q','-b','main');git('config','user.name','Tester');git('config','user.email','test@example.invalid');git('config','commit.gpgSign','false');
    const initial=commit('initial');git('tag','v1.0.0');
    const legacy=(id:string)=>commit('fix: '+id+'\n\nFull description '+id+'\n\nDevelopment-Thread: test\nChange-Id: '+id+'\nChange-Attempt: 1');
    const recovered=legacy('recovered'),missing=legacy('missing');git('tag','v2.0.0');
    const manual=commit('docs: ordinary commit');
    const sessions=join(root,'.laoban','sessions'),nested=join(root,'nested');
    await mkdir(nested);await writeFile(join(root,'.git','info','exclude'),'.laoban/\n');
    const record=async(number:number,revision:string,change:string,delivery:object,events:object[]=[],action='receive')=>{
        const id='2026-12-31-'+number+'-patch-'+action,dir=join(sessions,id);
        await mkdir(dir,{recursive:true});
        const time='2026-12-31T12:00:00Z';
        await writeFile(join(dir,'session.json'),JSON.stringify({schema:1,session:id,started:time,invocation:{request:{name:'patch'},args:[action]}}));
        await writeFile(join(dir,'result.json'),JSON.stringify({schema:1,session:id,completed:time,succeeded:false,commandsSucceeded:false,evidenceSucceeded:true,
            completionMetadata:{delivery:{revision,patchCheck:true,manifest:{version:1,project:'demo',baseRevision:initial,thread:{id:'test',title:'Test'},change:{id:change,attempt:1}},...delivery}}}));
        await writeFile(join(dir,'events.jsonl'),events.map(e=>JSON.stringify(e)+'\n').join(''));return id;
    };
    const observed=await record(11,recovered,'recovered',{filename:'original.zip'},[{kind:'patch-number-migrated',number:93}]);
    await record(17,missing,'missing',{filename:'unknown-number.zip'});
    await record(18,missing,'missing',{patchNumber:18,filename:'verify.zip'},[],'verify');
    const {readdir,readFile}=await import('node:fs/promises');
    const evidence=async()=>{
        const files=await readdir(join(root,'.laoban'),{recursive:true,withFileTypes:true});
        const entries=files.filter(f=>f.isFile()).map(f=>join(f.parentPath,f.name)).sort();
        return Promise.all(entries.map(async path=>[path,await readFile(path,'utf8')]));
    };
    const before=await evidence(),head=git('rev-parse','HEAD'),status=git('status','--porcelain'),refs=git('show-ref','--head');
    const run=async(...args:string[])=>{
        const result=await runCli(root,['release',...args,'--directory',nested]);assert.equal(result.status,0,result.stderr);return result.stdout;
    };
    const found=JSON.parse(await run('patch','93','--json')).matches[0];
    assert.equal(found.commit.revision,recovered);
    assert.deepEqual(found.commit.sessionProvenance,{patchNumber:93,filename:'original.zip',sessions:[observed]});
    assert.equal(found.commit.delivery.patchNumber,undefined);
    assert.match(await run('patch','93'),/recovered from session/);
    assert.equal(JSON.parse(await run('patch','17','--json')).matches.length,0);
    assert.equal(JSON.parse(await run('patch','18','--json')).matches.length,0);
    const prompt=await run('changes','--since','1.0.0','--prompt');
    assert.match(prompt,/Full description recovered/);assert.match(prompt,/Full description missing/);
    assert.match(prompt,/ordinary commit/);assert.match(prompt,/original.zip/);
    assert.deepEqual(await evidence(),before);
    assert.deepEqual([git('rev-parse','HEAD'),git('status','--porcelain'),git('show-ref','--head')],[head,status,refs]);
    await rm(join(sessions,observed),{recursive:true});
    const pruned=JSON.parse(await run('changes','--since','1.0.0','--json'));
    assert.deepEqual(new Set(pruned.commits.map((c:{revision:string})=>c.revision)),new Set([recovered,missing,manual]));
    assert.equal(JSON.parse(await run('patch','93','--json')).matches.length,0);
});
