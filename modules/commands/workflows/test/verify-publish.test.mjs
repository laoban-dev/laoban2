import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,rm,stat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {runCli} from '../test-support/cli-fixture.mjs';
import {root as workspace} from '../../script/test-support/publication-fixture.mjs';

test('real npm view checks fresh registry data, records status and honours publication guards', {timeout:60000},async t=>{
    const root=await mkdtemp(join(tmpdir(),'laoban-verify-release-'));t.after(()=>rm(root,{recursive:true,force:true}));
    const names=['@fixture/visible','@fixture/missing','@fixture/unknown','@fixture/disabled'];
    const version='2.0.0-alpha.2',old='2.0.0-alpha.1',stable='1.9.0';
    const queried=new Map();
    const server=createServer((req,res)=>{
        const name=decodeURIComponent(req.url.slice(1));
        const count=(queried.get(name)??0)+1;queried.set(name,count);
        const versions={[old]:{name,version:old,_id:name+'@'+old},[stable]:{name,version:stable,_id:name+'@'+stable}};
        if(name===names[0]||name===names[1]&&count>=4)versions[version]={name,version,_id:name+'@'+version};
        res.setHeader('Content-Type','application/json');
        res.setHeader('Cache-Control','no-store');
        if(name===names[2]){res.statusCode=503;res.end(JSON.stringify({error:'unavailable'}));return;}
        res.end(JSON.stringify({name,'dist-tags':{latest:old},versions}));
    });
    server.listen(0,'127.0.0.1');await once(server,'listening');
    t.after(()=>{server.closeAllConnections();return new Promise(resolve=>server.close(resolve));});
    const registry='http://127.0.0.1:'+server.address().port+'/';
    const write=async(file,text)=>{const target=join(root,file);await mkdir(join(target,'..'),{recursive:true});await writeFile(target,text);};
    const bundle=(await readFile(join(workspace,'.laoban/bundles/typescript.yaml'),'utf8'))
        .replace('https://registry.npmjs.org/',registry);
    await write('.laoban/bundles/typescript.yaml',bundle);
    await write('.laoban/laoban.yaml','name: fixture\nparents: [bundles/typescript]\n');
    await write('.laoban/components.yaml','{}\n');
    await write('.laoban/version.yaml','version: "'+version+'"\nalpha: 2\nbeta: 0\nrc: 0\n');
    for(const name of names)await write(name.split('/')[1]+'/module.laoban.yaml','name: '+JSON.stringify(name)+'\nlanguage: typescript\n'+(name===names[3]?'publish: false\n':''));
    const preview=await runCli(root,['verifyPublish','--build','--dry-run','--json']);
    assert.equal(preview.status,0,preview.stderr);
    const plan=JSON.parse(preview.stdout);
    assert.deepEqual(plan.nodes.map(n=>n.target.module).sort(),names.slice(0,3).sort());
    assert.ok(plan.nodes.every(n=>n.action.command.includes(registry)));
    assert.equal(queried.size,0);
    const result=await runCli(root,['verifyPublish','--build','-w','1']);
    assert.notEqual(result.status,0,result.stdout);
    assert.doesNotMatch(result.stdout,/\b@fixture\/visible\b/);
    assert.match(result.stdout,/@fixture\/missing\s+NOT-VISIBLE.*E404/);
    assert.match(result.stdout,/@fixture\/unknown\s+UNKNOWN/);
    assert.match(result.stdout,/3 checked: 1 published, 1 not visible, 1 unknown/);
    assert.match(result.stdout,/Session: /);
    assert.doesNotMatch(result.stdout+result.stderr,/@fixture\/disabled/);
    assert.doesNotMatch(result.stderr,/laoban admin log -p/);
    for(const name of names.slice(0,3))assert.equal(queried.get(name),1);
    assert.equal(queried.has(names[3]),false);
    const status=await runCli(root,['admin','status','--script','verifyPublish','--full','--json']);
    assert.equal(status.status,0,status.stderr);
    const records=JSON.parse(status.stdout).records;
    assert.equal(records.length,3,JSON.stringify(records));
    assert.equal(records.find(r=>r.directory==='visible').succeeded,true);
    assert.equal(records.find(r=>r.directory==='missing').succeeded,false);
    assert.equal(records.find(r=>r.directory==='unknown').succeeded,false);
    // Same fresh queries, different presentation. Full includes successful rows.
    const full=await runCli(root,['verifyPublish','--build','--full']);
    assert.notEqual(full.status,0);
    assert.match(full.stdout,/@fixture\/visible\s+PUBLISHED/);
    assert.match(full.stdout,/@fixture\/missing\s+NOT-VISIBLE/);
    assert.match(full.stdout,/@fixture\/unknown\s+UNKNOWN/);
    const json=await runCli(root,['verifyPublish','--build','--json']);
    assert.notEqual(json.status,0);
    const document=JSON.parse(json.stdout);
    assert.equal(document.version,version);
    assert.ok(document.session);
    assert.deepEqual(document.summary,{total:3,published:1,notVisible:1,unknown:1});
    assert.deepEqual(Object.fromEntries(document.rows.map(r=>[r.module,r.status])),{
        [names[0]]:'published',[names[1]]:'not-visible',[names[2]]:'unknown'});
    assert.match(document.rows.find(r=>r.module===names[1]).errors.join(' '),/E404/);
    assert.deepEqual(document.recordingErrors,[]);
    for(const name of names.slice(0,3))assert.equal(queried.get(name),3);
    assert.equal(queried.has(names[3]),false);
    // Fresh visibility on a later run; no Git changes or dist required.
    const second=await runCli(root,['verifyPublish','--build','--module','^@fixture/missing$']);
    assert.equal(second.status,0,second.stderr+'\n'+second.stdout);
    assert.match(second.stdout,/1 checked: 1 published, 0 not visible, 0 unknown/);
    assert.doesNotMatch(second.stdout,/@fixture\/missing/);
    assert.equal(queried.get(names[1]),4);
    const next=await runCli(root,['admin','status','--script','verifyPublish','--full','--json']);
    const visible=JSON.parse(next.stdout).records.find(r=>r.directory==='missing');
    assert.equal(visible.succeeded,true);
    const log=await readFile(join(root,'.laoban/sessions',visible.session,visible.logPath),'utf8');
    assert.ok(log.includes(JSON.stringify(names[1]+'@'+version)));
    const empty=await runCli(root,['verifyPublish','--build','--module','^@fixture/disabled$','--json']);
    assert.equal(empty.status,0,empty.stderr+'\n'+empty.stdout);
    assert.deepEqual(JSON.parse(empty.stdout).summary,{total:0,published:0,notVisible:0,unknown:0});
    assert.equal(queried.has(names[3]),false);

    // An explicit previous version must use the registry, not alter the
    // project's current version/counters, nor consult or create dist.
    const versionFile=join(root,'.laoban/version.yaml');
    const original=await readFile(versionFile);
    const beforeQueries=new Map(queried);
    const historicalPlan=await runCli(root,['verifyPublish','--build','--version',old,'--dry-run','--json']);
    assert.equal(historicalPlan.status,0,historicalPlan.stderr);
    assert.ok(JSON.parse(historicalPlan.stdout).nodes.every(n=>n.action.command.includes(n.target.module+'@'+old+'"')));
    assert.deepEqual(queried,beforeQueries);
    for(const invalid of ['latest','1.2','2.0.0;echo bad']){
        const rejected=await runCli(root,['verifyPublish','--version',invalid,'--json']);
        assert.notEqual(rejected.status,0,rejected.stdout);
        assert.match(rejected.stderr,/Invalid SemVer version/);
    }
    assert.deepEqual(queried,beforeQueries);
    const selected='^@fixture/(visible|missing)$';
    const historical=await runCli(root,['verifyPublish','--build','--version',old,'--full','--module',selected]);
    assert.equal(historical.status,0,historical.stderr);
    assert.match(historical.stdout,/Version 2\.0\.0-alpha\.1 .*2 checked: 2 published, 0 not visible, 0 unknown/);
    assert.match(historical.stdout,/@fixture\/visible\s+PUBLISHED/);
    const stableResult=await runCli(root,['verifyPublish','--version',stable,'--module',selected,'--json']);
    assert.equal(stableResult.status,0,stableResult.stderr);
    const stableReport=JSON.parse(stableResult.stdout);
    assert.equal(stableReport.version,stable);
    assert.deepEqual(stableReport.summary,{total:2,published:2,notVisible:0,unknown:0});
    const missingVersion=await runCli(root,['verifyPublish','--version','1.0.0','--module',selected,'--json']);
    assert.notEqual(missingVersion.status,0);
    const missingReport=JSON.parse(missingVersion.stdout);
    assert.equal(missingReport.version,'1.0.0');
    assert.deepEqual(missingReport.summary,{total:2,published:0,notVisible:2,unknown:0});
    assert.ok(missingReport.rows.every(r=>r.errors.some(e=>e.includes('@1.0.0'))));
    assert.deepEqual(await readFile(versionFile),original);
    for(const name of names)await assert.rejects(stat(join(root,name.split('/')[1],'dist')),{code:'ENOENT'});
    const currentPlan=await runCli(root,['verifyPublish','--build','--dry-run','--json']);
    assert.equal(currentPlan.status,0,currentPlan.stderr);
    assert.ok(JSON.parse(currentPlan.stdout).nodes.every(n=>n.action.command.includes(n.target.module+'@'+version+'"')));
    assert.equal(queried.has(names[3]),false);

    // Stale bundles that ignore args0 must not report a false historical
    // success after querying the project's current version.
    const beforeStale=new Map(queried);
    const stale=bundle.replace('args0|defaultFrom("version")','version');
    assert.notEqual(stale,bundle);
    await write('.laoban/bundles/typescript.yaml',stale);
    const unsafe=await runCli(root,['verifyPublish','--version',old,'--module',selected,'--json']);
    assert.notEqual(unsafe.status,0);
    assert.match(unsafe.stderr,/requires the updated npm-verify publication bundle/);
    assert.deepEqual(queried,beforeStale);
    assert.deepEqual(await readFile(versionFile),original);
});
