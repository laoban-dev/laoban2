import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,rm,symlink} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,dirname} from 'node:path';
import {runCli} from '../test-support/cli-fixture';

const first='2026-12-27-001-check',second='2026-12-27-002-patch-receive',third='2026-12-27-003-check';
const filename=(id:string,invocation?:string)=>'laoban-failure-'+id+(invocation?'-'+invocation:'')+'.md';

test('log --failure copies only recorded Markdown from the explicitly selected session',async t=>{
    const root=await mkdtemp(join(tmpdir(),'laoban-report-log-'));
    t.after(()=>rm(root,{recursive:true,force:true}));
    const sessions=join(root,'.laoban','sessions');
    const put=async(id:string,path:string,markdown:string)=>{
        const file=join(sessions,id,path);await mkdir(dirname(file),{recursive:true});await writeFile(file,markdown);
    };
    const plain='# Laoban check failure\n日本語 — actual failure\n';
    const nested='# Nested failure\n';
    const another='# Another nested failure\n';
    await put(first,filename(first),plain);
    await put(first,'logs/module-test/producer.log','IRRELEVANT LOG');
    await put(second,'invocations/002-test/'+filename(second,'002-test'),another);
    await put(second,'invocations/001-check/'+filename(second,'001-check'),nested);
    await put(second,'invocations/003-other/'+filename(first,'003-other'),'WRONG SESSION');
    await mkdir(join(sessions,third),{recursive:true});
    const copied:string[]=[];
    const run=(...args:string[])=>runCli(root,['log','--failure','--clip',...args],{
        copyToClipboard:async text=>{copied.push(text);}
    });
    const r=await run('--session',first);
    assert.equal(r.status,0,r.stderr);assert.equal(r.stdout,plain);
    assert.deepEqual(copied,[plain]);
    const n=await run('002-patch');
    assert.equal(n.status,0,n.stderr);assert.equal(n.stdout,nested+'\n\n---\n\n'+another);
    assert.deepEqual(copied,[plain,n.stdout]);
    for(const args of [[],['--session','unknown'],['--session',first,'-p','test']]){
        const missing=await run(...args);
        assert.notEqual(missing.status,0);assert.equal(missing.stdout,'');
    }
    assert.equal(copied.length,2);
    assert.match((await run()).stderr,/No recorded failure report in session .*003-check/);
});

test('log --failure never reads linked reports or linked invocation directories',async t=>{
    const root=await mkdtemp(join(tmpdir(),'laoban-report-links-'));
    t.after(()=>rm(root,{recursive:true,force:true}));
    const directory=join(root,'.laoban','sessions',first);
    const external=join(root,'outside');
    await mkdir(join(directory,'invocations'),{recursive:true});
    await mkdir(external);
    const secret=join(external,filename(first,'001-check'));
    await writeFile(secret,'SECRET');
    try{await symlink(external,join(directory,'invocations','001-check'),'junction');}
    catch(e){if(['EPERM','EACCES','ENOSYS'].includes((e as NodeJS.ErrnoException).code??'')){t.skip('links unavailable');return;}throw e;}
    const r=await runCli(root,['log','--failure','--session',first]);
    assert.notEqual(r.status,0);assert.doesNotMatch(r.stdout,/SECRET/);
    await writeFile(join(directory,filename(first)),'safe report');
    const safe=await runCli(root,['log','--failure']);
    assert.equal(safe.status,0,safe.stderr);assert.equal(safe.stdout,'safe report');
    await rm(join(directory,filename(first)));
    try{await symlink(secret,join(directory,filename(first)),'file');}
    catch(e){if(['EPERM','EACCES','ENOSYS'].includes((e as NodeJS.ErrnoException).code??''))return;throw e;}
    const linked=await runCli(root,['log','--failure']);
    assert.notEqual(linked.status,0);assert.equal(linked.stdout,'');
});


test('a failed check prints the copy command which returns its actual failure report',async t=>{
    const root=await mkdtemp(join(tmpdir(),'laoban-report-command-'));
    t.after(()=>rm(root,{recursive:true,force:true}));
    await mkdir(join(root,'.laoban'));
    await writeFile(join(root,'.laoban','laoban.yaml'),JSON.stringify({name:'fixture',scripts:{
        check:{description:'Check',script:'file:pwd'}
    }}));
    const result=await runCli(root,['check','--workers','invalid']);
    assert.notEqual(result.status,0);
    const path=result.stdout.match(/^Failure report: (.+)$/m)?.[1]?.trim();
    const session=result.stdout.match(/^Copy failure report: laoban admin log --failure --session (\S+) --clip$/m)?.[1];
    assert.ok(path,result.stdout);assert.ok(session,result.stdout);
    const copied:string[]=[];
    const logged=await runCli(root,['admin','log','--failure','--session',session,'--clip'],{
        copyToClipboard:async text=>{copied.push(text);}
    });
    assert.equal(logged.status,0,logged.stderr);
    assert.equal(logged.stdout,await readFile(path,'utf8'));
    assert.deepEqual(copied,[logged.stdout]);
});
