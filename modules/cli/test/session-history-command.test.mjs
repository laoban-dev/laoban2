import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {mkdtemp,mkdir,writeFile,rm,readFile,readdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
const require=createRequire(import.meta.url);
const {runCommander}=require('@laoban/cli-commander');
const {registerCommands,nativeCommandServices}=require('../src/commands');
const {compileSessionQuery,sessionHistoryRow}=require('../src/session-history-command');
const {decodeSessionHistory}=require('@laoban/session');
const sha='a'.repeat(40),id=n=>'2026-12-24-'+String(n).padStart(3,'0')+'-check',at=n=>'2026-12-24T00:00:'+String(n).padStart(2,'0')+'.000Z';
const git=(n)=>({kind:'repository',commitSha:n%2?sha:'b'.repeat(40),commitMessage:'Subject '+n+'\nBody '+n,dirty:n%2===0,changedFiles:n%2?[]:['file.ts']});
test('session history uses regex command, status, dirty, commit and full-message filters before limiting; handles old and missing metadata',async t=>{
    const root=await mkdtemp(join(tmpdir(),'laoban-session-history-cli-'));t.after(()=>rm(root,{recursive:true,force:true}));
    const local=join(root,'.laoban'),sessions=join(local,'sessions');await mkdir(sessions,{recursive:true});
    // Neither valid YAML nor Git is needed to inspect saved sessions.
    await writeFile(join(local,'laoban.yaml'),': [ invalid');
    for(let n=1;n<=14;n++){
        const directory=join(sessions,id(n));await mkdir(directory);
        const invocation={request:n===13?{command:'file:pwd'}:{name:n%2?'check':'test'},args:n===13?['two words']:[],options:{mode:n===13?'failing':'make'}};
        if(n===2)invocation.git=git(n);
        else if(n!==1)invocation.metadata={command:n===13?'run':n%2?'check':'test',git:git(n)};
        if(n!==14)await writeFile(join(directory,'session.json'),JSON.stringify({schema:1,session:id(n),started:at(n),invocation}));
        if(n!==12)await writeFile(join(directory,'result.json'),JSON.stringify({schema:1,session:id(n),completed:at(n),succeeded:n%3!==0,commandsSucceeded:n%3!==0,evidenceSucceeded:true}));
    }
    const run=async(...args)=>{
        let stdout='',stderr='';
        const out={writeOut:s=>{stdout+=s},writeErr:s=>{stderr+=s}};
        const services={...nativeCommandServices(out.writeOut,out.writeErr),cwd:()=>root,loadWorkspace:()=>{throw Error('no workspace load')},gitSnapshot:()=>{throw Error('no Git read')}};
        let code;
        try{code=await runCommander({name:'laoban',description:'test'},(cli,command)=>registerCommands(cli,command,services),['admin','sessions',...args],out);}
        catch(e){code=1;stderr+=(e.errors??[String(e)]).join('\n');}
        return {code,stdout,stderr};
    };
    const json=async(...args)=>{const r=await run(...args,'--json');assert.equal(r.code,0,r.stderr);return JSON.parse(r.stdout).rows;};
    const defaultRows=await json();assert.deepEqual(defaultRows.map(r=>r.session),Array.from({length:10},(_,i)=>id(14-i)));
    assert.equal(defaultRows[0].command,null);assert.equal(defaultRows[0].status,'passed');
    assert.equal(defaultRows[1].commandLine,'run file:pwd "two words" --failing');
    assert.equal(defaultRows[2].status,'unknown');
    assert.deepEqual((await json('--last','3')).map(r=>r.session),[id(14),id(13),id(12)]);
    assert.deepEqual((await json('--last','2','--command','^check$')).map(r=>r.session),[id(11),id(9)]);
    assert.deepEqual((await json('--command','^run .*failing$')).map(r=>r.session),[id(13)]);
    assert.deepEqual((await json('--command','two words')).map(r=>r.session),[id(13)]);
    assert.deepEqual((await json('--command','^CHECK$')),[]);
    assert.equal((await json('--all','--command','.*')).length,13);
    assert.deepEqual((await json('--command','test','--dirty','--failed')).map(r=>r.session),[id(6)]);
    assert.deepEqual((await json('--command','check','--successful','--last','2')).map(r=>r.session),[id(11),id(7)]);
    assert.deepEqual((await json('--status','unknown')).map(r=>r.session),[id(12)]);
    assert.deepEqual((await json('--message','BODY 2','--commit','bbbb','--all')).map(r=>r.session),[id(2)]);
    assert.deepEqual((await json('--session',id(2)))[0].git,git(2));
    assert.equal((await json('--clean','--all')).some(r=>r.session===id(1)||r.session===id(14)),false);
    assert.equal((await json('--all')).length,14);
    const table=await run('--session',id(2));assert.equal(table.code,0,table.stderr);
    assert.match(table.stdout,/SESSION\s+COMMAND\s+STATUS\s+COMMIT\s+DIRTY\s+MESSAGE/);
    assert.match(table.stdout,/Subject 2/);assert.doesNotMatch(table.stdout,/Body 2|file\.ts/);
    for(const args of [['--command','['],['--last','0'],['--last','1','--all'],['--dirty','--clean'],['--status','bad'],['--failed','--successful'],['--commit','not-hex'],['--session','../bad']]){
        const r=await run(...args);assert.notEqual(r.code,0);assert.equal(r.stdout,'');
    }
    assert.equal((await readdir(sessions)).length,14);
});
test('legacy request name, metadata precedence, no inferred result and query validation',()=>{
    const decoded=decodeSessionHistory(id(1),{schema:1,session:id(1),started:at(1),invocation:{request:{name:'test'},git:git(1)}},undefined).value;
    const row=sessionHistoryRow(decoded);assert.equal(row.command,'test');assert.equal(row.status,'unknown');assert.deepEqual(row.git,git(1));
    assert.ok(compileSessionQuery({status:'unknown'}).value.matches(row));
    assert.ok(!compileSessionQuery({failed:true}).value.matches(row));
    assert.ok(compileSessionQuery({clean:true}).value.matches(row));
    assert.ok(!compileSessionQuery({dirty:true}).value.matches(row));
});
