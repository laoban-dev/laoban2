import {createRequire} from 'node:module';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,cp,rm,readFile,readdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync,execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
const require=createRequire(import.meta.url);
const {localObservationStore:createObservationStore}=require('@laoban/node-session');
const observationFiles=require('@laoban/filesystem-local');
const localObservationStore=root=>createObservationStore(root,{paths:observationFiles.nativePathOperations,inspect:observationFiles.inspectLocalPath,list:observationFiles.readLocalDirectoryEntries,readBytes:observationFiles.readLocalBinaryFile});
const cli=fileURLToPath(new URL('../test-support/entry.cjs',import.meta.url));
const workspace=fileURLToPath(new URL('../../../../',import.meta.url));
const preload=['--conditions=development','--require',require.resolve('ts-node/register/transpile-only')];
const old={schemaVersion:1,session:'2000-01-01-001-check',instance:'old',invocation:'check',script:'test',step:1,directory:'modules/a',
    attribution:{project:'fixture',module:'a',component:null},finishedAt:'2000-01-01T10:00:00Z',succeeded:true,exitCode:0,errors:[],warnings:[],
    metrics:{tests:999,passed:999,suites:99}};

test('real make check renders declarative summary from its own session after failed tests; admin is read only',async t=>{
    const root=await mkdtemp(join(tmpdir(),'laoban-metric-summary-'));t.after(()=>rm(root,{recursive:true,force:true}));
    const local=join(root,'.laoban');await mkdir(local);
    for(const name of ['common','typescript','node-test','jest'])await cp(join(workspace,'.laoban','bundles',name+'.yaml'),join(local,name+'.yaml'));
    await mkdir(join(local,'reporters'));await cp(join(workspace,'.laoban','reporters','node-test-json.mjs'),join(local,'reporters','node-test-json.mjs'));
    await writeFile(join(local,'laoban.yaml'),JSON.stringify({name:'fixture',parents:['common','typescript','node-test','jest'],properties:{testRunner:'node'}}));
    // Same self-hosting package.json shape, pointing to the actual source CLI.
    const quote=s=>'"'+s.replaceAll('\\','/')+'"';
    await writeFile(join(root,'package.json'),JSON.stringify({name:'fixture',private:true,scripts:{laoban:'node --conditions=development --require '+quote(preload[2])+' '+quote(cli)}}));
    await writeFile(join(root,'pnpm-workspace.yaml'),'packages:\n  - modules/*\n');
    await writeFile(join(root,'.gitignore'),'.log\n.laoban/status/\n.laoban/profile/\n.laoban/results/\n.laoban/sessions/\n.laoban/cache/\ntsc-results.txt\ntest-results.json\n.node-test-state.json\nnode_modules/\npnpm-lock.yaml\n');
    for(const name of ['a','b']){
        const dir=join(root,'modules',name);await mkdir(dir,{recursive:true});
        await writeFile(join(dir,'module.laoban.yaml'),JSON.stringify({name,language:'typescript'}));
        await writeFile(join(dir,'package.json'),JSON.stringify({name,private:true,scripts:{build:'node compile.cjs',test:'node --test --test-reporter=spec --test-reporter-destination=stdout --test-reporter=../../.laoban/reporters/node-test-json.mjs --test-reporter-destination=test-results.json'}}));
        await writeFile(join(dir,'compile.cjs'),"require('node:fs').writeFileSync('tsc-results.txt','Files: 2\\nTotal time: 0.1s\\n')");
        await writeFile(join(dir,'one.test.mjs'),"import {test} from 'node:test';test('pass',()=>{});");
    }
    const git=(...args)=>execFileSync('git',['-C',root,...args],{stdio:'pipe'});
    git('init','-q');git('config','user.name','Fixture');git('config','user.email','fixture@example.invalid');git('config','commit.gpgsign','false');git('add','.');git('commit','-qm','initial');
    const store=localObservationStore(local);await store.appendStatus(old);await store.appendProfile({...old,durationNs:500});
    await writeFile(join(root,'modules/b/one.test.mjs'),"import {test,describe} from 'node:test';describe('suite',()=>{test('pass',()=>{});test('fail',()=>{throw Error('intentional failure')});});");
    const env={...process.env,TS_NODE_PROJECT:join(workspace,'tsconfig.json')};delete env.NODE_TEST_CONTEXT;delete env.LAOBAN_SESSION;
    const run=(...args)=>spawnSync(process.execPath,[...preload,cli,...args],{cwd:root,env,encoding:'utf8',timeout:60000});
    const dry=run('check','--dry-run','--json');assert.equal(dry.status,0,dry.stderr);
    const plan=JSON.parse(dry.stdout);assert.equal(plan.nodes.length,5);assert.equal(plan.nodes[0].action.command,'pnpm install');assert.ok(plan.nodes[1].action.command.includes('./modules/b'));
    assert.equal(plan.nodes.at(-1).action.command,'pnpm laoban admin metrics --script test --session current');
    assert.equal(plan.nodes[3].action.stopOnError,false);
    const empty=run('check','--dry-run','--json','-m','^a$');assert.equal(empty.status,0,empty.stderr);assert.deepEqual(JSON.parse(empty.stdout).nodes,[]);
    const result=run('check');assert.notEqual(result.status,0,result.stdout);
    assert.match(result.stderr,/Check FAILED/);
    assert.match(result.stdout,/Tests: 1 passed, 1 failed \(2 total; 1 observed report\(s\)\)/);
    assert.doesNotMatch(result.stdout,/TOTAL \(1\)\s+test\s+module\s+cumulative/);
    const sessions=await readdir(join(local,'sessions'));const session=sessions.find(s=>s.endsWith('-check'));
    assert.ok(session);assert.ok(result.stdout.includes('Session: '+session));
    const failure=await readFile(join(local,'sessions',session,'laoban-failure-'+session+'.md'),'utf8');
    assert.match(failure,/Exit code 1/);assert.match(failure,/intentional failure/);
    assert.doesNotMatch(result.stdout,/modules\/a\/test-results.json|"tests":999/);
    const recorded=JSON.parse(await readFile(join(local,'sessions',session,'result.json'),'utf8'));
    assert.equal(recorded.commandsSucceeded,false);assert.equal(recorded.commands.value.results.at(-1).kind,'success');
    const full=run('admin','metrics','--script','test');assert.equal(full.status,0,full.stderr);
    assert.match(full.stdout,/TOTAL \(1\)\s+test\s+module\s+cumulative/);
    const latest=run('admin','metrics','--script','test','--json');assert.equal(latest.status,0,latest.stderr);
    const parsed=JSON.parse(latest.stdout);assert.equal(parsed.session,session);
    assert.deepEqual(parsed.totals[0].metrics,{tests:2,passed:1,failed:1,skipped:0,todo:0,cancelled:0,suites:1});
    assert.ok(parsed.totals[0].durationNs>0);
    const execution=parsed.rows.find(r=>r.kind==='execution');assert.equal(execution.scope,'workspace');assert.equal(execution.succeeded,false);assert.ok(execution.durationNs>0);
    assert.equal(parsed.rows.some(r=>r.directory==='modules/a'),false);
    const history=run('admin','metrics','--script','test','--session',old.session,'--json');assert.equal(history.status,0,history.stderr);assert.equal(JSON.parse(history.stdout).totals[0].metrics.tests,999);
    const invalid=run('admin','metrics','--session','current');assert.notEqual(invalid.status,0);assert.match(invalid.stderr,/enclosing Laoban execution/);
    assert.deepEqual(await readdir(join(local,'sessions')),sessions);
});
