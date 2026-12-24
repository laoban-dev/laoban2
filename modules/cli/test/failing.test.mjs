import {createRequire} from 'node:module';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readdir,rm,cp,stat,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync,execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
const require=createRequire(import.meta.url);
const {runCommander}=require('@laoban/cli-commander');
const {nativeCommandServices,registerCommands}=require('../src/commands');
const {localObservationStore}=require('@laoban/session/local');
const {valueOrThrow:ok}=require('@laoban/errors');
const workspace=fileURLToPath(new URL('../../../',import.meta.url));

async function fixture(t,{jest=false,nodeModules=[],jestModules=[],reverseRunners=false,changes}={}){
    const root=await mkdtemp(join(tmpdir(),'laoban-failing-'));
    t.after(()=>rm(root,{recursive:true,force:true}));
    const config=join(root,'.laoban');await mkdir(config);
    const parents=['common','typescript',...(reverseRunners?['jest','node-test']:['node-test','jest'])];
    for(const name of parents)await cp(join(workspace,'.laoban','bundles',name+'.yaml'),join(config,name+'.yaml'));
    await writeFile(join(config,'laoban.yaml'),JSON.stringify({name:'fixture',parents,properties:{testRunner:jest?'jest':'node'},scripts:{
        retry:{description:'Retry per module',status:true,script:{command:'file:mkDir(ran)',linksOrder:true}},
        strict:{description:'Only valid for b',status:true,script:'file:${module.retryCommand}'},
        custom:{description:'Compose via template',script:'script:${args0}'}
    }}));
    const modules=[['a',[]],['b',['a']],['c',['b']],['d',['c']],['e',[]],['f',[]]];
    for(const [name,links] of modules){
        const directory=join(root,'modules',name);await mkdir(directory,{recursive:true});
        await writeFile(join(directory,'module.laoban.yaml'),JSON.stringify({name,language:'typescript',links,component:name==='b'?'client':'lib',...(name==='b'?{retryCommand:'pwd'}:{}),...(nodeModules.includes(name)?{testRunner:'node'}:jestModules.includes(name)?{testRunner:'jest'}:{})}));
    }
    const store=localObservationStore(config);
    let ordinal=0;
    const add=async(module,script,succeeded,{project='fixture',invocation='check',session='2026-01-01-001-check',time=1,directory='modules/'+module}={})=>
        store.appendStatus({schemaVersion:1,session,instance:'fixture-'+(++ordinal),invocation,script,step:1,
            directory,finishedAt:new Date(Date.UTC(2026,0,1,0,0,time)).toISOString(),succeeded,exitCode:succeeded?0:1,
            errors:succeeded?[]:['failure'],warnings:[],attribution:{project,module,component:null}},directory);
    const run=async(...args)=>{
        let stdout='',stderr='';
        const output={writeOut:s=>{stdout+=s},writeErr:s=>{stderr+=s}};
        const services={...nativeCommandServices(output.writeOut,output.writeErr),cwd:()=>root,
            changes:changes??(async()=>{throw Error('Unexpected Git read in --failing mode')})};
        let code;
        try{code=await runCommander({name:'laoban',description:'test'},
            (cli,command)=>registerCommands(cli,command,services),args,output);}
        catch(e){code=1;stderr+=(e.errors??[String(e)]).join('\n')+'\n';}
        return {code,stdout,stderr};
    };
    const success=async(...args)=>{const r=await run(...args);assert.equal(r.code,0,r.stderr);return r.stdout;};
    const plan=async(...args)=>JSON.parse(await success(...args,'--failing','--dry-run','--json'));
    return {root,config,store,add,run,success,plan};
}

test('native check/test/compile retry exact failed modules and regenerate pnpm filters and report targets',async t=>{
    const {root,config,add,plan,success,run}=await fixture(t);
    const empty=await plan('check');assert.deepEqual(empty.nodes,[]);
    assert.equal(await success('check','--failing'),'No failing modules to retry\n');
    await assert.rejects(stat(join(config,'sessions')),{code:'ENOENT'});
    await add('a','test',false);
    await add('a','test',true,{invocation:'test',session:'2026-01-01-002-test',time:2});
    await add('b','test',false);await add('c','compile',false,{invocation:'compile'});
    await add('e','publish',false);await add('f','test',false,{project:'other'});
    await add(null,'test',false,{directory:'.'});await add('removed','test',false);
    const check=await plan('check');
    assert.deepEqual(check.options,{mode:'failing',clean:false});
    assert.deepEqual(check.impact,{changed:null,affected:['b','c'],reason:'latest failed status'});
    const commands=check.nodes.map(n=>n.action.command);
    const filter='pnpm --filter "./modules/b" --filter "./modules/c" --fail-if-no-match';
    assert.deepEqual(commands,[filter+' -r run build',filter+' -r --if-present run test --test-rerun-failures=".node-test-state.json"','pnpm laoban admin metrics --script test --session current']);
    for(const n of check.nodes.slice(0,2)){
        assert.deepEqual(n.action.validationMembers,['b','c']);
        assert.deepEqual(n.action.reports.map(r=>r.module),['b','c']);
    }
    assert.deepEqual((await plan('test')).impact.affected,['b']);
    assert.deepEqual((await plan('compile')).impact.affected,['c']);
    assert.deepEqual((await plan('custom','test')).impact.affected,['b']);
    assert.deepEqual((await plan('check','--component','client')).impact.affected,['b']);
    assert.deepEqual((await plan('check','--directory',join(root,'modules','a'))).nodes,[]);
    assert.deepEqual((await plan('check','--directory',join(root,'modules','a'),'--all')).impact.affected,['b','c']);
    for(const flag of ['--make','--build']){
        const bad=await run('check','--failing',flag,'--directory',join(root,'missing'));
        assert.notEqual(bad.code,0);assert.match(bad.stderr,/--make.*--build.*--failing/);
    }
    assert.match((await run('run','echo hello','--failing')).stderr,/named script/);
    await assert.rejects(stat(join(config,'sessions')),{code:'ENOENT'});
});

test('per-module retry executes only failed owners, keeps links order and records normal success',async t=>{
    const {root,config,store,add,plan,success}=await fixture(t);
    await add('b','retry',false);await add('d','retry',false);
    const p=await plan('retry');
    assert.deepEqual(p.impact.affected,['b','d']);
    assert.deepEqual(p.nodes.map(n=>n.target.module),['b','d']);
    assert.ok(p.edges.some(e=>e.from===p.nodes[1].id&&e.to===p.nodes[0].id));
    await success('retry','--failing');
    for(const name of ['b','d'])assert.ok((await stat(join(root,'modules',name,'ran'))).isDirectory());
    for(const name of ['a','c','e','f'])await assert.rejects(stat(join(root,'modules',name,'ran')),{code:'ENOENT'});
    const statuses=ok(await store.readStatus());
    assert.deepEqual(statuses.filter(s=>s.succeeded).map(s=>s.attribution.module).sort(),['b','d']);
    assert.deepEqual((await plan('retry')).nodes,[]);
    const sessions=await readdir(join(config,'sessions'));
    assert.equal(await success('retry','--failing'),'No failing modules to retry\n');
    assert.deepEqual(await readdir(join(config,'sessions')),sessions);
});

test('failing reads status only and fails closed on corrupt history',async t=>{
    const {config,add,plan,run}=await fixture(t);
    await add('b','test',false);
    await mkdir(join(config,'profile'));await writeFile(join(config,'profile','broken.jsonl'),'broken\n');
    assert.deepEqual((await plan('test')).impact.affected,['b']);
    await writeFile(join(config,'status','broken.jsonl'),'broken\n');
    const bad=await run('test','--failing','--dry-run','--json');
    assert.notEqual(bad.code,0);assert.match(bad.stderr,/broken.jsonl/);assert.equal(bad.stdout,'');
});

test('native pnpm retry runs one filtered test command, collects only its module reports and clears via ordinary status',async t=>{
    const {root,config,store,add,plan,success}=await fixture(t);
    await writeFile(join(root,'package.json'),JSON.stringify({name:'fixture',private:true}));
    await writeFile(join(root,'pnpm-workspace.yaml'),'packages:\n  - modules/*\n');
    for(const name of ['a','b','c','d','e','f']){
        const directory=join(root,'modules',name);
        await writeFile(join(directory,'package.json'),JSON.stringify({name,private:true,scripts:{test:'node producer.cjs'}}));
        await writeFile(join(directory,'producer.cjs'),`const fs=require('node:fs');fs.writeFileSync('ran','yes');fs.writeFileSync('test-results.json',JSON.stringify({success:true,duration_ms:10,counts:{tests:3,passed:3,failed:0,skipped:0,todo:0,cancelled:0,suites:1}}));`);
    }
    await add('b','test',false);await add('c','compile',false);await add('a','test',true);
    const p=await plan('test');
    assert.equal(p.nodes.length,1);assert.deepEqual(p.nodes[0].action.validationMembers,['b']);
    await success('test','--failing');
    assert.ok((await stat(join(root,'modules','b','ran'))).isFile());
    for(const name of ['a','c','d','e','f'])await assert.rejects(stat(join(root,'modules',name,'ran')),{code:'ENOENT'});
    assert.ok((await stat(join(config,'results','modules','b','test-results.json'))).isFile());
    const statuses=ok(await store.readStatus());
    const recovery=statuses.find(r=>r.attribution.module==='b'&&r.succeeded);
    assert.deepEqual(recovery.metrics,{tests:3,passed:3,failed:0,skipped:0,todo:0,cancelled:0,suites:1});
    assert.deepEqual((await plan('test')).nodes,[]);
    assert.deepEqual((await plan('check')).impact.affected,['c']);
});

test('healthy modules are not expanded or validated for a failure retry',async t=>{
    const {add,plan}=await fixture(t);
    await add('b','strict',false);
    const p=await plan('strict');
    assert.deepEqual(p.impact.affected,['b']);
    assert.deepEqual(p.nodes.map(n=>[n.target.module,n.action.command]),[['b','pwd']]);
});

test('Jest bundle reuses exact pnpm filters and adds onlyFailures only for retries',async t=>{
    const {config,add,plan,success}=await fixture(t,{jest:true,changes:async()=>({kind:'paths',baseline:'working-tree',paths:['modules/b/src.ts']})});
    await writeFile(join(config,'config.yaml'),'nodeTestConcurrency: 2\n');
    await add('b','test',false);await add('c','compile',false);
    const check=await plan('check');
    const filter='pnpm --filter "./modules/b" --filter "./modules/c" --fail-if-no-match';
    const flags=' --json --outputFile="test-results.json"';
    const retry=' --onlyFailures --passWithNoTests'+flags;
    assert.deepEqual(check.nodes.map(n=>n.action.command),[filter+' -r run build',filter+' -r --if-present run test'+retry,'pnpm laoban admin metrics --script test --session current']);
    assert.deepEqual((await plan('compile')).nodes.map(n=>n.action.command),['pnpm --filter "./modules/c" --fail-if-no-match -r run build']);
    assert.deepEqual((await plan('test')).nodes.map(n=>n.action.command),['pnpm --filter "./modules/b" --fail-if-no-match -r --if-present run test'+retry]);
    const build=JSON.parse(await success('test','--build','--dry-run','--json'));
    assert.deepEqual(build.nodes.map(n=>n.action.command),['pnpm -r --if-present run test'+flags]);
    const make=JSON.parse(await success('test','--make','--dry-run','--json'));
    assert.deepEqual(make.impact.affected,['b','c','d']);
    assert.deepEqual(make.nodes.map(n=>n.action.command),['pnpm --filter "./modules/b" --filter "./modules/c" --filter "./modules/d" --fail-if-no-match -r --if-present run test'+flags]);
});

test('mixed runner contributions partition commands without leaking Node or Jest flags',async t=>{
    const {config,add,plan}=await fixture(t,{jest:true,nodeModules:['c']});
    await writeFile(join(config,'config.yaml'),'nodeTestConcurrency: 2\n');
    await add('b','test',false);await add('c','test',false);
    const p=await plan('test');assert.equal(p.nodes.length,2);
    const byModule=m=>p.nodes.find(n=>n.action.validationMembers.includes(m));
    assert.deepEqual(byModule('b').action.validationMembers,['b']);
    assert.deepEqual(byModule('c').action.validationMembers,['c']);
    assert.match(byModule('b').action.command,/--onlyFailures --passWithNoTests --json/);
    assert.doesNotMatch(byModule('b').action.command,/--test-concurrency|--test-rerun-failures/);
    assert.match(byModule('c').action.command,/--test-concurrency=2 --test-rerun-failures=/);
    assert.doesNotMatch(byModule('c').action.command,/--onlyFailures|--json/);
    assert.match(byModule('b').action.reports[0].definition.extract,/numPassedTests/);
    assert.match(byModule('c').action.reports[0].definition.extract,/\.counts\.passed/);
});

test('Node default and explicit Jest override select exactly one runner in either import order',async t=>{
    for(const reverseRunners of [false,true]){
        const {success,plan,add}=await fixture(t,{jestModules:['b'],reverseRunners});
        const build=JSON.parse(await success('test','--build','--dry-run','--json'));
        const prep=build.nodes.filter(n=>n.target.scope==='module');
        assert.deepEqual(prep.map(n=>n.target.module).sort(),['a','c','d','e','f']);
        assert.ok(prep.every(n=>n.action.command==='rmFile(.node-test-state.json)'&&!n.action.status));
        const native=build.nodes.filter(n=>n.target.scope==='workspace');
        assert.equal(native.length,2);
        const jest=native.find(n=>n.action.validationMembers.includes('b'));
        assert.deepEqual(jest.action.validationMembers,['b']);
        assert.match(jest.action.command,/--json --outputFile=/);
        assert.doesNotMatch(jest.action.command,/--test-rerun-failures|--onlyFailures/);
        const node=native.find(n=>n.action.validationMembers.includes('a'));
        assert.deepEqual(node.action.validationMembers,['a','c','d','e','f']);
        assert.match(node.action.command,/--test-rerun-failures=/);
        assert.doesNotMatch(node.action.command,/--json|--onlyFailures/);
        await add('a','test',false);await add('b','test',false);
        const retry=await plan('test');
        assert.equal(retry.nodes.length,2);
        assert.ok(retry.nodes.every(n=>n.target.scope==='workspace'));
    }
});

test('Jest bundle collects native JSON including zero-suite no-op without fabricating a suite duration',async t=>{
    const {root,config,store,add,success,plan}=await fixture(t,{jest:true});
    await writeFile(join(root,'package.json'),JSON.stringify({name:'fixture',private:true}));
    await writeFile(join(root,'pnpm-workspace.yaml'),'packages:\n  - modules/*\n');
    const makeReport=(suites,passed)=>({success:true,startTime:1000,testResults:Array.from({length:suites},()=>({endTime:1200})),numTotalTests:passed,numPassedTests:passed,numFailedTests:0,numPendingTests:0,numTodoTests:0,numTotalTestSuites:suites});
    for(const [name,report] of [['b',makeReport(1,2)],['c',makeReport(0,0)]]){
        const directory=join(root,'modules',name);
        await writeFile(join(directory,'package.json'),JSON.stringify({name,private:true,scripts:{test:'node producer.cjs'}}));
        // Portable test double of Jest's JSON interface, not a second test runner.
        await writeFile(join(directory,'producer.cjs'),`const assert=require('node:assert/strict');assert.deepEqual(process.argv.slice(2),['--onlyFailures','--passWithNoTests','--json','--outputFile=test-results.json']);require('node:fs').writeFileSync('test-results.json',JSON.stringify(${JSON.stringify(report)}));`);
        await add(name,'test',false);
    }
    await success('test','--failing');
    const statuses=ok(await store.readStatus()),profiles=ok(await store.readProfile());
    const b=statuses.find(s=>s.attribution.module==='b'&&s.succeeded),c=statuses.find(s=>s.attribution.module==='c'&&s.succeeded);
    assert.deepEqual(b.metrics,{tests:2,passed:2,failed:0,skipped:0,todo:0,suites:1});
    assert.deepEqual(c.metrics,{tests:0,passed:0,failed:0,skipped:0,todo:0,suites:0});
    assert.equal(profiles.find(p=>p.attribution.module==='b').durationNs,200000000);
    assert.equal(profiles.some(p=>p.attribution.module==='c'),false);
    assert.deepEqual(JSON.parse(await readFile(join(config,'results','modules','c','test-results.json'),'utf8')),makeReport(0,0));
    assert.deepEqual((await plan('test')).nodes,[]);
});

// Optional real Jest integration. No dependency is added to this Node-based repo.
// Supply the installed Jest CLI path to exercise cross-process cache behaviour.
const jestCli=process.env.LAOBAN_TEST_JEST_CLI;
test('actual Jest uses its persisted failure cache across two Laoban invocations',{skip:!jestCli},async t=>{
    const {root,store,run,success,plan}=await fixture(t,{jest:true});
    await writeFile(join(root,'package.json'),JSON.stringify({name:'fixture',private:true}));
    await writeFile(join(root,'pnpm-workspace.yaml'),'packages:\n  - modules/*\n');
    const b=join(root,'modules','b');
    await writeFile(join(b,'package.json'),JSON.stringify({name:'b',private:true,scripts:{test:'node "'+jestCli+'" --runInBand'},jest:{cacheDirectory:'<rootDir>/.jest-cache'}}));
    await writeFile(join(b,'bad.test.js'),"test('bad',()=>expect(1).toBe(2));test('other',()=>expect(1).toBe(1));\n");
    await writeFile(join(b,'good.test.js'),"test('good',()=>expect(1).toBe(1));\n");
    const failed=await run('test','--build','--module','^b$');assert.notEqual(failed.code,0);
    const before=ok(await store.readStatus()).find(s=>s.attribution.module==='b');
    assert.equal(before.succeeded,false);assert.equal(before.metrics.tests,3);assert.equal(before.metrics.failed,1);
    await writeFile(join(b,'bad.test.js'),"test('fixed',()=>expect(1).toBe(1));test('other',()=>expect(1).toBe(1));\n");
    await success('test','--failing');
    const after=ok(await store.readStatus()).find(s=>s.attribution.module==='b'&&s.succeeded);
    assert.equal(after.metrics.tests,2);assert.equal(after.metrics.suites,1);
    assert.deepEqual((await plan('test')).nodes,[]);
});

// Native Node state is maintained by the runner, not by Laoban's history.
test('Node retry runs only failed tests, then ordinary make and build reset selected modules',async t=>{
    const {root,store}=await fixture(t);
    const env={...process.env,TS_NODE_PROJECT:join(workspace,'tsconfig.json')};delete env.NODE_TEST_CONTEXT;
    const cli=join(workspace,'modules','cli','src','index.ts');
    const run=async(...args)=>{const r=spawnSync(process.execPath,['--conditions=development','--require',require.resolve('ts-node/register/transpile-only'),cli,...args],{cwd:root,env,encoding:'utf8',timeout:60000});assert.ifError(r.error);return {code:r.status,stdout:r.stdout,stderr:r.stderr};};
    const success=async(...args)=>{const r=await run(...args);assert.equal(r.code,0,r.stderr||r.stdout);return r.stdout;};
    const plan=async(...args)=>JSON.parse(await success(...args,'--failing','--dry-run','--json'));
    await writeFile(join(root,'package.json'),JSON.stringify({name:'fixture',private:true}));
    await writeFile(join(root,'pnpm-workspace.yaml'),'packages:\n  - modules/*\n');
    await mkdir(join(root,'.laoban','reporters'));
    await cp(join(workspace,'.laoban','reporters','node-test-json.mjs'),join(root,'.laoban','reporters','node-test-json.mjs'));
    const b=join(root,'modules','b'),a=join(root,'modules','a'),state='.node-test-state.json';
    await writeFile(join(a,state),'untouched');
    await writeFile(join(b,'package.json'),JSON.stringify({name:'b',private:true,scripts:{test:'node --test --test-reporter=spec --test-reporter-destination=stdout --test-reporter=../../.laoban/reporters/node-test-json.mjs --test-reporter-destination=test-results.json'}}));
    const source=passed=>`import {test} from 'node:test';
import assert from 'node:assert/strict';
import {appendFileSync} from 'node:fs';
test('good',()=>{appendFileSync('executed','good\\n')});
test('bad',()=>{appendFileSync('executed','bad\\n');assert.ok(${passed})});
`;
    const executed=async()=>(await readFile(join(b,'executed'),'utf8')).trim().split('\n');
    await writeFile(join(b,'suite.test.mjs'),source(false));
    await writeFile(join(root,'.gitignore'),'.node-test-state.json\n.log\nexecuted\n.laoban/status/\n.laoban/profile/\n.laoban/results/\n.laoban/sessions/\ntest-results.json\npnpm-lock.yaml\nnode_modules/\n');
    const git=(...args)=>execFileSync('git',['-C',root,...args],{stdio:'pipe'});
    git('init','-q');git('config','user.name','Fixture');git('config','user.email','fixture@example.invalid');git('config','commit.gpgsign','false');git('add','.');git('commit','-qm','initial');
    const first=await run('test','--build','--module','^b$');
    assert.notEqual(first.code,0,first.stdout);
    assert.deepEqual(await executed(),['good','bad']);
    assert.ok((await stat(join(b,state))).isFile());
    const before=ok(await store.readStatus()).find(s=>s.attribution.module==='b');
    assert.equal(before.succeeded,false);assert.equal(before.metrics.tests,2);assert.equal(before.metrics.failed,1);
    await writeFile(join(b,'suite.test.mjs'),source(true));
    const retry=await plan('test');
    assert.equal(retry.nodes.length,1);assert.match(retry.nodes[0].action.command,/--test-rerun-failures=/);
    await success('test','--failing');
    assert.deepEqual(await executed(),['good','bad','bad']);
    const after=ok(await store.readStatus()).find(s=>s.attribution.module==='b'&&s.succeeded);
    // Node reports previously passed tests as passes in its native aggregate.
    // The execution marker above proves only the failed body actually ran.
    assert.equal(after.metrics.tests,2);assert.equal(after.metrics.passed,2);assert.equal(after.metrics.failed,0);
    assert.deepEqual((await plan('test')).nodes,[]);
    const make=JSON.parse(await success('test','--make','--module','^b$','--dry-run','--json'));
    assert.deepEqual(make.nodes.map(n=>n.action.command),['rmFile(.node-test-state.json)','pnpm --filter "./modules/b" --fail-if-no-match -r --if-present run test --test-rerun-failures=".node-test-state.json"']);
    await success('test','--make','--module','^b$');
    assert.deepEqual(await executed(),['good','bad','bad','good','bad']);
    await success('test','--build','--module','^b$');
    assert.deepEqual(await executed(),['good','bad','bad','good','bad','good','bad']);
    assert.equal(await readFile(join(a,state),'utf8'),'untouched');
});
