import {createRequire} from 'node:module';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,cp,rm,readFile,readdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync,execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
const require=createRequire(import.meta.url);
const {localObservationStore}=require('@laoban/session/local');
const {renderMetrics}=require('../src/history-command');
const cli=fileURLToPath(new URL('../src/index.ts',import.meta.url));
const workspace=fileURLToPath(new URL('../../../',import.meta.url));
const preload=['--conditions=development','--require',require.resolve('ts-node/register/transpile-only')];
const old={schemaVersion:1,session:'2000-01-01-001-check',instance:'old',invocation:'check',script:'test',step:1,directory:'modules/a',
    attribution:{project:'fixture',module:'a',component:null},finishedAt:'2000-01-01T10:00:00Z',succeeded:true,exitCode:0,errors:[],warnings:[],
    metrics:{tests:999,passed:999,suites:99}};

test('generic metrics presentation keeps missing values blank and preserves machine-readable durations',()=>{
    const records=[old,{...old,session:'2026-12-24-001-check',instance:'new',directory:'modules/b',metrics:{files:4,tests:0}}];
    const session=records[1].session;
    const json=JSON.parse(renderMetrics('/root',{json:true},session,records,[]));
    assert.equal(json.rows.length,1);assert.equal(json.rows[0].metrics.tests,0);assert.equal(json.rows[0].durationNs,null);
    assert.deepEqual(json.totals[0].metrics,{files:4,tests:0});
    assert.doesNotMatch(renderMetrics('/root',{},session,records,[]),/999|modules\/a/);
    assert.match(renderMetrics('/root',{},'none',records,[]),/No recorded metrics/);
});

test('metrics table right-aligns dynamic numeric columns, missing cells, durations and totals',()=>{
    const session='2026-12-24-001-check';
    const a={...old,session,instance:'a',metrics:{tests:7,passed:6,failed:1,score:-1.25}};
    const b={...old,session,instance:'b',directory:'modules/b',attribution:{...old.attribution,module:'b'},metrics:{tests:120,passed:120,score:3}};
    const execution={...old,session,instance:'exec',directory:'.',attribution:{...old.attribution,module:null},metrics:undefined};
    const [sessionTitle,gitTitle,header,...lines]=renderMetrics('/root',{},session,[a,b,execution],[
        {...a,durationNs:9000000},{...b,durationNs:12340000000},{...execution,durationNs:20000000000}
    ]).trimEnd().split('\n');
    assert.equal(sessionTitle,'Session: '+session);assert.equal(gitTitle,'Git: not recorded');
    assert.deepEqual(lines.slice(-2),[sessionTitle,gitTitle]);
    const row=directory=>lines.find(line=>line.startsWith(directory));
    const right=(line,column,value)=>{
        const end=header.indexOf(column)+column.length;
        assert.equal(line.slice(end-value.length,end),value,column+' on '+line);
    };
    for(const [directory,tests,passed,score,duration] of [
        ['modules/a','7','6','-1.25','0.01s'],['modules/b','120','120','3','12.34s'],
        ['TOTAL','127','126','1.75','12.35s']
    ]){
        const line=row(directory);assert.ok(line);
        right(line,'tests',tests);right(line,'passed',passed);right(line,'score',score);right(line,'TIME',duration);
    }
    right(row('modules/a'),'failed','1');right(row('TOTAL'),'failed','1');
    right(row('modules/b'),'failed','      ');
    right(row('.'),'tests','     ');right(row('.'),'TIME','20.00s');
});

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
    await writeFile(join(root,'.gitignore'),'.log\n.laoban/status/\n.laoban/profile/\n.laoban/results/\n.laoban/sessions/\ntsc-results.txt\ntest-results.json\n.node-test-state.json\nnode_modules/\n');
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
    const plan=JSON.parse(dry.stdout);assert.equal(plan.nodes.length,4);assert.ok(plan.nodes[0].action.command.includes('./modules/b'));
    assert.equal(plan.nodes.at(-1).action.command,'pnpm laoban admin metrics --script test --session current');
    assert.equal(plan.nodes[2].action.stopOnError,false);
    const empty=run('check','--dry-run','--json','-m','^a$');assert.equal(empty.status,0,empty.stderr);assert.deepEqual(JSON.parse(empty.stdout).nodes,[]);
    const result=run('check');assert.notEqual(result.status,0,result.stdout);
    assert.match(result.stderr,/exit code 1/);
    assert.match(result.stdout,/TOTAL \(1\)\s+test\s+module\s+cumulative/);
    const sessions=await readdir(join(local,'sessions'));const session=sessions.find(s=>s.endsWith('-check'));
    assert.ok(session);assert.ok(result.stdout.includes('Session: '+session));
    assert.doesNotMatch(result.stdout,/modules\/a\/test-results.json|"tests":999/);
    const recorded=JSON.parse(await readFile(join(local,'sessions',session,'result.json'),'utf8'));
    assert.equal(recorded.commandsSucceeded,false);assert.equal(recorded.commands.value.results.at(-1).kind,'success');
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
