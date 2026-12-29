import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createFailureEvidence,renderValidationFailureDetails,renderFailureReport,renderValidationObservations} from '../src/failure-report';
import type {StatusRecord} from '@laoban/session';

const session='2026-12-26-075-publish';
const record=(module:string,script:string,errors:readonly string[],succeeded=false):StatusRecord=>({
    session,instance:module,invocation:'publish',script,step:1,directory:'modules/'+module,
    attribution:{project:'sample',module,component:null},schemaVersion:1,finishedAt:'2026-12-26T00:00:00Z',
    succeeded,exitCode:null,errors,warnings:[]
});

test('console projects the exact underlying test and compiler causes, not successful reports',()=>{
    const e=createFailureEvidence('check');
    e.session={id:session,rootCommand:'publish',invocationId:'002-check',event:async()=>{}};
    e.status(record('@scope/inspect','test',['validates descriptions — test/validate-command.test.ts:18:4\nExpected missing-build-script\nActual: missing description']));
    e.status(record('@scope/compile','compile',['src/index.ts(3,4): error TS2322: Type mismatch']));
    e.status(record('@scope/ok','test',[],true));
    e.command('internal-id','internal.log','workspace producer', ['Exit code 1'],'',null,true,'test','.');
    e.incomplete('modules/remaining/result.json: report missing (no observation recorded)');
    assert.equal(renderValidationFailureDetails(e),[
        'Reported failures (2):',
        '  @scope/inspect — test',
        '  validates descriptions — test/validate-command.test.ts:18:4',
        '  Expected missing-build-script',
        '  Actual: missing description',
        '  @scope/compile — compile',
        '  src/index.ts(3,4): error TS2322: Type mismatch',
        'Missing or incomplete reports (not confirmed failures) (1):',
        '  modules/remaining/result.json: report missing (no observation recorded)',
        'Inspect: laoban admin log --session '+session,
        ''
    ].join('\n'));
});

test('unstructured command tail retains the final error; independent failures and missing reports stay bounded',()=>{
    const e=createFailureEvidence('test');
    e.command('id','log','workspace> native test',['Exit code 7'],'x'.repeat(9000)+'\nACTUAL NATIVE ERROR',null,false,'test','.');
    for(let n=0;n<270;n++){
        e.status(record('pkg-'+n,'test',['assertion '+n]));
        e.incomplete('missing '+n);
    }
    const console=renderValidationFailureDetails(e);
    assert.match(console,/Reported failures \(270\)/);
    assert.match(console,/267 more/);
    assert.match(console,/Missing or incomplete reports \(not confirmed failures\) \(270\)/);
    assert.match(console,/269 more/);
    assert.match(console,/ACTUAL NATIVE ERROR/);
    assert.doesNotMatch(console,/assertion 269|missing 269|x{181}/);
    assert.ok(console.length<2500);
});

test('Windows assertion diff is a short project-relative preview; the persisted report is unchanged',()=>{
    const e=createFailureEvidence('check');
    e.root='C:/git/laoban2';
    e.session={id:session,rootCommand:'check',event:async()=>{}};
    const diagnostic=['global help and nested command help — C:\\git\\laoban2\\modules\\cli\\test\\cli.test.mjs:14:1',
        'AssertionError [ERR_ASSERTION]: Expected values to be strictly deep-equal:',
        '+ actual - expected','  [',"    'git',","+   'impact',","    'module-graph',",'  ]',
        '    at TestContext.<anonymous> (C:/git/laoban2/modules/cli/test/cli.test.mjs:28:12)'].join('\n');
    e.status(record('laoban','test',[diagnostic,'another failure']));
    const console=renderValidationFailureDetails(e);
    assert.match(console,/modules[\\/]cli[\\/]test[\\/]cli.test.mjs:14:1/);
    assert.match(console,/AssertionError.*strictly deep-equal/);
    assert.match(console,/\+   'impact'/);
    assert.match(console,/More diagnostics in session/);
    assert.doesNotMatch(console,/C:[/\\]git|TestContext|module-graph|another failure/);
    assert.match(console,/Inspect: laoban admin log -p laoban --session /);
    const full=renderFailureReport(e,Error('failed'),{kind:'unavailable',reason:'test'});
    assert.match(full,/TestContext/);
    assert.match(full,/another failure/);
    assert.match(full,/C:\\git/);
});

test('observed totals do not equate other tests or failed suites with failed assertions',()=>{
    const e=createFailureEvidence('check');
    e.status({...record('a','test',[]),metrics:{tests:10,passed:6,failed:1,skipped:2,todo:1,failedSuites:1}});
    e.status({...record('b','compile',[],true),metrics:{compileErrors:0}});
    assert.equal(renderValidationObservations(e),'Compilation: 1/1 observed reports passed.\nTests: 6 passed, 1 failed, 3 other outcomes (10 total; 1 observed report(s)). 1 failed test suite(s).\n');
});

test('nested publish presents the validation cause before the parent failures and blocks later release steps',async t=>{
    const {mkdtemp,mkdir,writeFile,readdir,rm,stat,readFile}=await import('node:fs/promises');
    const {tmpdir}=await import('node:os');
    const {join}=await import('node:path');
    const {spawnSync}=await import('node:child_process');
    const root=await mkdtemp(join(tmpdir(),'laoban-publish-diagnostics-'));
    t.after(()=>rm(root,{recursive:true,force:true}));
    const command=[process.execPath,'--conditions=development','--require',require.resolve('ts-node/register/transpile-only'),
        join(__dirname,'../test-support/entry.cjs')];
    const launcher=join(root,'child.cjs');
    await writeFile(launcher,'const {spawnSync}=require("node:child_process");const r=spawnSync('+JSON.stringify(command[0])+','+
        JSON.stringify(command.slice(1))+'.concat(process.argv.slice(2)),{stdio:"inherit"});process.exitCode=r.status??1;');
    const call=(name:string)=>'global:node "'+launcher.replaceAll('\\','/')+'" '+name+' --build';
    const scripts={
        publish:{description:'Publish',script:[call('preparePublish'),'global:node -e "require(\'node:fs\').writeFileSync(\'uploaded\',\'yes\')"']},
        preparePublish:{description:'Prepare',script:call('check')},
        check:{description:'Check',script:'script:test'},
        test:{description:'Test',script:{command:'global:node producer.cjs',result:{
            scope:'modules',file:'result.json',extractor:'jq',extract:'{status: .success, errors: .errors}'}}}
    };
    await mkdir(join(root,'.laoban'));
    await mkdir(join(root,'inspect'));
    await mkdir(join(root,'invalid'));
    await writeFile(join(root,'invalid','module.laoban.yaml'),JSON.stringify({name:'@fixture/invalid'}));
    await writeFile(join(root,'.laoban','laoban.yaml'),JSON.stringify({name:'fixture',scripts}));
    await writeFile(join(root,'inspect','module.laoban.yaml'),JSON.stringify({name:'@fixture/inspect'}));
    await writeFile(join(root,'producer.cjs'),'require("node:fs").writeFileSync("inspect/result.json",'+
        JSON.stringify(JSON.stringify({success:false,errors:['validate-command.test.ts:18:4 — expected missing-build-script; actual missing description']}))+
        ');require("node:fs").writeFileSync("invalid/result.json","{broken");console.log("IRRELEVANT SUCCESS");process.exitCode=1;');
    const r=spawnSync(command[0]!,[...command.slice(1),'publish','--build'],{
        cwd:root,encoding:'utf8',timeout:60000,env:{...process.env,TS_NODE_PROJECT:join(__dirname,'../../../../tsconfig.json')}
    });
    assert.equal(r.status,1,r.stderr+'\n'+r.stdout);
    assert.match(r.stdout,/@fixture\/inspect — test\s+validate-command\.test\.ts:18:4 — expected missing-build-script; actual missing description/);
    assert.doesNotMatch(r.stdout,/IRRELEVANT SUCCESS/);
    assert.match(r.stdout,/Missing or incomplete reports \(not confirmed failures\) \(1\):\s+invalid\/result.json: report incomplete or invalid/);
    assert.doesNotMatch(r.stdout,/After correcting the failure/);
    const sessions=join(root,'.laoban','sessions');
    const ids=await readdir(sessions);
    assert.equal(ids.length,1);
    const id=ids[0]!;
    assert.ok(id.endsWith('-publish'));
    assert.ok(r.stdout.includes('laoban admin log -p @fixture/inspect --session '+id));
    const invocations=join(sessions,id,'invocations');
    const checks=(await readdir(invocations)).filter(name=>name.endsWith('-check'));
    assert.equal(checks.length,1);
    const check=join(invocations,checks[0]!);
    const reports=(await readdir(check)).filter(name=>name.endsWith('.md'));
    assert.equal(reports.length,1);
    assert.match(await readFile(join(check,reports[0]!),'utf8'),/actual missing description/);
    await assert.rejects(stat(join(root,'uploaded')),{code:'ENOENT'});
});
