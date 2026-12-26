import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readdir,rm,cp,stat,readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {ok, fixture} from '../test-support/failing-fixture.mjs';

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
    assert.deepEqual(commands,['pnpm install',filter+' -r run build',filter+' -r --if-present run test --test-rerun-failures=".node-test-state.json"','pnpm laoban admin metrics --script test --session current']);
    for(const n of check.nodes.slice(1,3)){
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
    const reverse=await plan('retry','--links-order','reverse');
    assert.deepEqual(reverse.nodes.map(n=>n.target.module),['d','b']);
    assert.ok(reverse.edges.some(e=>e.from===reverse.nodes[1].id&&e.to===reverse.nodes[0].id));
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
    assert.deepEqual(check.nodes.map(n=>n.action.command),['pnpm install',filter+' -r run build',filter+' -r --if-present run test'+retry,'pnpm laoban admin metrics --script test --session current']);
    assert.deepEqual((await plan('compile')).nodes.map(n=>n.action.command),['pnpm install','pnpm --filter "./modules/c" --fail-if-no-match -r run build']);
    assert.deepEqual((await plan('test')).nodes.map(n=>n.action.command),['pnpm install','pnpm --filter "./modules/b" --fail-if-no-match -r --if-present run test'+retry]);
    const build=JSON.parse(await success('test','--build','--dry-run','--json'));
    assert.deepEqual(build.nodes.map(n=>n.action.command),['pnpm install','pnpm -r --if-present run test'+flags]);
    const make=JSON.parse(await success('test','--make','--dry-run','--json'));
    assert.deepEqual(make.impact.affected,['b','c','d']);
    assert.deepEqual(make.nodes.map(n=>n.action.command),['pnpm install','pnpm --filter "./modules/b" --filter "./modules/c" --filter "./modules/d" --fail-if-no-match -r --if-present run test'+flags]);
});

test('mixed runner contributions partition commands without leaking Node or Jest flags',async t=>{
    const {config,add,plan}=await fixture(t,{jest:true,nodeModules:['c']});
    await writeFile(join(config,'config.yaml'),'nodeTestConcurrency: 2\n');
    await add('b','test',false);await add('c','test',false);
    const p=await plan('test');assert.equal(p.nodes.length,3);
    assert.equal(p.nodes[0].action.command,'pnpm install');
    const byModule=m=>p.nodes.find(n=>n.action.validationMembers?.includes(m));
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
        assert.equal(build.nodes[0].action.command,'pnpm install');
        const native=build.nodes.filter(n=>n.target.scope==='workspace'&&n.action.command!=='pnpm install');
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
        assert.equal(retry.nodes.length,3);
        assert.equal(retry.nodes[0].action.command,'pnpm install');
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
    assert.deepEqual(b.metrics,{tests:2,passed:2,failed:0,skipped:0,todo:0,suites:1,failedSuites:0,runtimeErrorSuites:0});
    assert.deepEqual(c.metrics,{tests:0,passed:0,failed:0,skipped:0,todo:0,suites:0,failedSuites:0,runtimeErrorSuites:0});
    assert.equal(profiles.find(p=>p.attribution.module==='b').durationNs,200000000);
    assert.equal(profiles.some(p=>p.attribution.module==='c'),false);
    assert.deepEqual(JSON.parse(await readFile(join(config,'results','modules','c','test-results.json'),'utf8')),makeReport(0,0));
    assert.deepEqual((await plan('test')).nodes,[]);
});

test('standard workspace compile/test filters use module declarations in build, make and failing mode',async t=>{
    const {root,add,plan,run}=await fixture(t,{jest:true,changes:async()=>({kind:'paths',baseline:'working-tree',paths:['modules/b/src.ts']})});
    const update=async(name,settings)=>{
        const path=join(root,'modules',name,'module.laoban.yaml');
        await writeFile(path,JSON.stringify({...JSON.parse(await readFile(path,'utf8')),...settings}));
    };
    await update('a',{compile:false});await update('b',{test:false});await update('c',{compile:false,test:false});
    const inspect=async(...args)=>{
        const r=await run(...args,'--dry-run','--json');assert.equal(r.code,0,r.stderr);return JSON.parse(r.stdout);
    };
    const verify=(p,kind,names)=>{
        const selected=p.nodes.filter(n=>n.action.command.includes(kind==='compile'?' -r run build':' -r --if-present run test'));
        assert.equal(selected.length,names.length?1:0,kind);
        if(!names.length)return;
        const action=selected[0].action;
        assert.deepEqual(action.validationMembers,names);
        assert.deepEqual(action.reports.map(r=>r.module),names);
        assert.deepEqual([...action.command.matchAll(/--filter "\.\/modules\/([^"]+)"/g)].map(m=>m[1]),names);
        assert.match(action.command,/--fail-if-no-match/);
    };
    const build=await inspect('check','--build');
    verify(build,'compile',['b','d','e','f']);verify(build,'test',['a','d','e','f']);
    const make=await inspect('check','--make');
    const eligible=kind=>make.impact.affected.filter(n=>!({compile:['a','c'],test:['b','c']}[kind].includes(n))).sort();
    verify(make,'compile',eligible('compile'));verify(make,'test',eligible('test'));
    const empty=await inspect('compile','--build','--module','^c$');verify(empty,'compile',[]);
    verify(await inspect('test','--build','--module','^b$'),'test',[]);
    // Historical failures can predate the guard: retry must still honour it.
    for(const name of ['a','b','c','d']){
        await add(name,'compile',false);await add(name,'test',false);
    }
    const retry=await plan('check');
    verify(retry,'compile',['b','d']);verify(retry,'test',['a','d']);
    assert.match(retry.nodes.find(n=>n.action.command.includes('run test')).action.command,/--onlyFailures/);
    await update('a',{test:'false'});
    assert.notEqual((await run('test','--build','--dry-run')).code,0);
});

test('real pnpm build and test never execute, clean, archive or measure disabled modules',async t=>{
    const {root,config,store,success}=await fixture(t,{jest:true});
    await writeFile(join(root,'package.json'),JSON.stringify({name:'fixture',private:true}));
    await writeFile(join(root,'pnpm-workspace.yaml'),'packages:\n  - modules/*\n');
    const excluded={compile:['a','c'],test:['b','c']};
    const reports={compile:'tsc-results.txt',test:'test-results.json'};
    const report={success:true,startTime:1000,testResults:[{endTime:1200}],numTotalTests:2,numPassedTests:2,numFailedTests:0,numPendingTests:0,numTodoTests:0,numTotalTestSuites:1};
    const names=['a','b','c','d','e','f'];
    for(const name of names){
        const directory=join(root,'modules',name),descriptor=join(directory,'module.laoban.yaml');
        const details=JSON.parse(await readFile(descriptor,'utf8'));
        for(const kind of ['compile','test']){
            if(excluded[kind].includes(name)){
                details[kind]=false;
                await writeFile(join(directory,reports[kind]),'stale excluded report');
            }
        }
        await writeFile(descriptor,JSON.stringify(details));
        await writeFile(join(directory,'package.json'),JSON.stringify({name,private:true,scripts:{build:'node producer.cjs compile',test:'node producer.cjs test'}}));
        await writeFile(join(directory,'producer.cjs'),`const fs=require('node:fs');const kind=process.argv[2];if(JSON.parse(fs.readFileSync('module.laoban.yaml','utf8'))[kind]===false)throw Error('disabled module ran');fs.writeFileSync('ran-'+kind,'yes');fs.writeFileSync(${JSON.stringify(reports)}[kind],kind==='compile'?'Files: 1\\nTotal time: 0.1s\\n':JSON.stringify(${JSON.stringify(report)}));`);
    }
    for(const kind of ['compile','test']){
        await success(kind,'--build');
        const eligible=names.filter(n=>!excluded[kind].includes(n));
        const statuses=ok(await store.readStatus()).filter(s=>s.script===kind&&s.attribution.module);
        const profiles=ok(await store.readProfile()).filter(p=>p.script===kind&&p.attribution.module);
        assert.deepEqual(statuses.map(s=>s.attribution.module).sort(),eligible);
        assert.deepEqual(profiles.map(p=>p.attribution.module).sort(),eligible);
        for(const s of statuses){
            assert.equal(s.succeeded,true);
            assert.deepEqual(s.metrics,kind==='compile'?{compileErrors:0,files:1}:{tests:2,passed:2,failed:0,skipped:0,todo:0,suites:1,failedSuites:0,runtimeErrorSuites:0});
        }
        for(const name of names){
            const dir=join(root,'modules',name);
            const archive=join(config,'results','modules',name,reports[kind]);
            if(excluded[kind].includes(name)){
                assert.equal(await readFile(join(dir,reports[kind]),'utf8'),'stale excluded report');
                await assert.rejects(stat(join(dir,'ran-'+kind)),{code:'ENOENT'});
                await assert.rejects(stat(archive),{code:'ENOENT'});
            }else{
                assert.equal(await readFile(join(dir,'ran-'+kind),'utf8'),'yes');
                assert.ok((await stat(archive)).isFile());
            }
        }
    }
});

test('Node test preparation skips test:false even when build requests all modules',async t=>{
    const {root,success}=await fixture(t);
    const path=join(root,'modules','a','module.laoban.yaml');
    await writeFile(path,JSON.stringify({...JSON.parse(await readFile(path,'utf8')),test:false}));
    const p=JSON.parse(await success('test','--build','--dry-run','--json'));
    assert.deepEqual(p.nodes.filter(n=>n.target.scope==='module').map(n=>n.target.module).sort(),['b','c','d','e','f']);
    const command=p.nodes.find(n=>n.action.command.includes(' -r --if-present run test')).action;
    assert.deepEqual(command.validationMembers,['b','c','d','e','f']);
    assert.deepEqual(command.reports.map(r=>r.module),['b','c','d','e','f']);
    assert.doesNotMatch(command.command,/--filter "\.\/modules\/a"/);
});
