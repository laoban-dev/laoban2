import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';

interface CliResult {status:number;stdout:string;stderr:string}
const {runCli,sourcePreload,cli}=require('../test-support/cli-fixture.mjs') as {
    runCli:(root:string,args:readonly string[])=>Promise<CliResult>;
    sourcePreload:readonly string[];
    cli:string;
};
interface QualityResult {
    status:boolean;
    metrics:Record<string,number>;
    warnings:string[];
    evidence:{complexity?:{files:{file:string;category:string}[]}};
    measurements:{complexity?:Record<string,{errors?:string[]}>};
}

test('complexity monitors use existing check, history, ignore and ratchet semantics',async t=>{
    const root=await mkdtemp(join(tmpdir(),'laoban-complexity-'));
    t.after(()=>rm(root,{recursive:true,force:true}));
    const write=async(file:string,text:string)=>{
        const path=join(root,file);await mkdir(dirname(path),{recursive:true});await writeFile(path,text);
    };
    const releaseCli=[process.execPath,...sourcePreload,cli].map(s=>'"'+s+'"').join(' ');
    await write('.laoban/laoban.yaml',JSON.stringify({name:'complexity-demo',parents:['bundles/common'],variables:{releaseCli}}));
    await write('.laoban/bundles/common.yaml',await readFile(join(__dirname,'../../../../.laoban/bundles/common.yaml'),'utf8'));
    await write('.laoban/components.yaml','core: {dependsOn: []}\n');
    await write('a/module.laoban.yaml','name: a\nlanguage: typescript\ncomponent: core\n');
    await write('a/src/index.ts','function f() {\n'+Array.from({length:11},()=> 'if (true) {}').join('\n')+'\n}');
    await write('a/test/f.test.ts','switch (1) { case 1: break; }');
    await write('a/test/fixtures/invalid.ts','function {');
    const settings='.laoban/metrics.yaml';
    const monitored='architecture:\n  components:\n    enforcement: gate\ncomplexity:\n  if-statements:\n    enforcement: monitor\n  switch-statements:\n    enforcement: monitor\n  function-length:\n    enforcement: monitor\n';
    await write(settings,monitored);
    const run=(...args:string[])=>runCli(root,args);
    const live=await run('admin','metrics','check','--json');
    assert.equal(live.status,0,live.stderr);
    const actual=JSON.parse(live.stdout) as QualityResult;
    const numeric=Object.fromEntries(Object.entries(actual.metrics).filter(([key])=>key.startsWith('complexity.')));
    assert.deepEqual(numeric,{
        'complexity.if-statements.production:core':11,'complexity.if-statements.test:core':0,
        'complexity.switch-statements.production:core':0,'complexity.switch-statements.test:core':1,
        'complexity.function-length.production:core':1,'complexity.function-length.test:core':0
    });
    assert.deepEqual(actual.warnings,[]);
    assert.equal(actual.metrics['complexity-size.lines.production:core'],13);
    assert.equal(actual.metrics['complexity-size.ordinary-functions.production:core'],1);
    assert.equal(actual.metrics['complexity-size.react-functions.production:core'],0);
    const detail=await run('admin','metrics','check','--by','module','--component','^core$','--top','1');
    assert.equal(detail.status,0,detail.stderr);
    assert.match(detail.stdout,/SELECTED TOTAL/);
    assert.match(detail.stdout,/IF \/ 100 LINES/);
    assert.match(detail.stdout,/Top 1 IF by function \(direct\):/);
    assert.match(detail.stdout,/11\s+a\/src\/index.ts:1:1 f/);
    const hidden=await run('admin','metrics','check','--top','0');
    assert.equal(hidden.status,0,hidden.stderr);
    assert.doesNotMatch(hidden.stdout,/Top 0|Top 5/);
    for(const flags of [['--by','invalid'],['--top','-1'],['--json','--module','a']]){
        const rejected=await run('admin','metrics','check',...flags);
        assert.notEqual(rejected.status,0,flags.join(' '));
    }
    assert.deepEqual(actual.evidence.complexity?.files.map(f=>[f.file,f.category]),[
        ['a/src/index.ts','production'],['a/test/f.test.ts','test']
    ]);
    const selected=await run('admin','metrics','check','--module','^no-match$','--record');
    assert.equal(selected.status,0,selected.stderr);
    const full=JSON.parse(await readFile(join(root,'.laoban/metrics-result.json'),'utf8')) as QualityResult;
    assert.deepEqual(full.metrics,actual.metrics);
    assert.deepEqual(full.evidence,actual.evidence);
    const recorded=await run('qualityCheck','--build');
    assert.equal(recorded.status,0,recorded.stderr+'\n'+recorded.stdout);
    const archived=JSON.parse(await readFile(join(root,'.laoban/results/quality-metrics.json'),'utf8')) as QualityResult;
    assert.deepEqual(archived.metrics,actual.metrics);
    const history=await run('admin','metrics','--script','qualityCheck','--json');
    assert.equal(history.status,0,history.stderr);
    const firstHistory=JSON.parse(history.stdout) as {session:string;rows:{metrics:Record<string,number>}[]};
    const rows=firstHistory.rows;
    assert.equal(rows.filter(r=>r.metrics['complexity.if-statements.production:core']===11).length,1);
    await write('a/src/index.ts','function f() { if (true) {} }');
    const second=await run('qualityCheck','--build');
    assert.equal(second.status,0,second.stderr+'\n'+second.stdout);
    const compare=await run('admin','metrics','--compare','--against',firstHistory.session,'--json');
    assert.equal(compare.status,0,compare.stderr);
    const comparison=JSON.parse(compare.stdout) as {counts:{metric:string;previous:number;current:number;delta:number}[]};
    assert.deepEqual(comparison.counts.find(r=>r.metric==='complexity.if-statements.production:core'),{
        metric:'complexity.if-statements.production:core',previous:11,current:1,delta:-10
    });
    const ratchet=await run('admin','metrics','ratchet','--tighten');
    assert.equal(ratchet.status,0,ratchet.stderr);
    assert.equal(await readFile(join(root,settings),'utf8'),monitored);
    await write('a/src/bad.ts','function {');
    const incomplete=await run('admin','metrics','check','--json');
    assert.equal(incomplete.status,0,incomplete.stderr);
    const invalid=JSON.parse(incomplete.stdout) as QualityResult;
    assert.equal(Object.keys(invalid.metrics).some(k=>k.startsWith('complexity.')||k.startsWith('complexity-size.')),false);
    assert.ok(invalid.measurements.complexity?.['if-statements']?.errors?.length);
    assert.match(incomplete.stderr,/Warning: complexity.if-statements/);
    const architecture=await run('admin','architecture','--json');
    assert.equal(architecture.status,0,architecture.stderr);
    assert.doesNotMatch(architecture.stdout,/complexity/);
    await write(settings,monitored.replaceAll('monitor','ignore'));
    const ignored=await run('admin','metrics','check','--json');
    assert.equal(ignored.status,0,ignored.stderr);
    assert.equal((JSON.parse(ignored.stdout) as QualityResult).evidence.complexity,undefined);
});

test('selected complexity text never limits architecture enforcement or recorded workspace evidence',async t=>{
    const root=await mkdtemp(join(tmpdir(),'laoban-quality-selection-'));
    t.after(()=>rm(root,{recursive:true,force:true}));
    const write=async(file:string,text:string)=>{
        const path=join(root,file);await mkdir(dirname(path),{recursive:true});await writeFile(path,text);
    };
    await write('.laoban/laoban.yaml','name: selection-demo\n');
    await write('.laoban/components.yaml','core: {dependsOn: []}\nother: {dependsOn: []}\n');
    await write('a/module.laoban.yaml','name: a\nlanguage: typescript\ncomponent: core\n');
    await write('b/module.laoban.yaml','name: b\nlanguage: typescript\ncomponent: other\n');
    await write('a/src/index.ts','function f() { if (true) {} }');
    await write('b/src/index.ts','import fs from "node:fs";\nfunction g() { if (true) {} if (false) {} }');
    await write('.laoban/metrics.yaml','architecture: {hexagonal: {enforcement: gate}}\ncomplexity: {if-statements: {enforcement: monitor}}\n');
    const run=(...args:string[])=>runCli(root,['admin','metrics',...args]);
    const live=await run('check','--json');
    assert.equal(live.status,1);
    assert.match(live.stderr,/architecture.hexagonal \[other\]: actual 1, limit 0/);
    const full=JSON.parse(live.stdout) as QualityResult;
    assert.equal(full.status,false);
    assert.equal(full.metrics['complexity.if-statements.production:core'],1);
    assert.equal(full.metrics['complexity.if-statements.production:other'],2);
    const cases=[
        {selection:['--module','^a$'],visible:/a\/src\/index.ts/},
        {selection:['--component','^core$'],visible:/a\/src\/index.ts/},
        {selection:['--module','^missing$'],visible:/No modules match the selection/}
    ];
    const report=join(root,'.laoban/metrics-result.json');
    for(const {selection,visible} of cases){
        const selected=await run('check','--by','module',...selection,'--record');
        assert.equal(selected.status,1,selected.stderr);
        assert.equal(selected.stderr,live.stderr);
        assert.match(selected.stdout,/Selected complexity presentation only; enforcement and recording cover the complete workspace/);
        assert.match(selected.stdout,/SELECTED TOTAL/);
        assert.match(selected.stdout,visible);
        assert.doesNotMatch(selected.stdout,/b\/src\/index.ts/);
        const recorded=JSON.parse(await readFile(report,'utf8')) as QualityResult;
        assert.deepEqual(recorded,full);
        // The script runner acquires this create-only report between runs.
        await rm(report);
        const ratchet=await run('ratchet','--tighten',...selection);
        assert.equal(ratchet.status,1);
        assert.match(ratchet.stderr,/complete workspace/);
    }
});

test('cyclomatic excess ratchets independently by component and category, with exact thresholds and retained evidence',async t=>{
    const root=await mkdtemp(join(tmpdir(),'laoban-cyclomatic-'));
    t.after(()=>rm(root,{recursive:true,force:true}));
    const write=async(file:string,text:string)=>{
        const path=join(root,file);await mkdir(dirname(path),{recursive:true});await writeFile(path,text);
    };
    const code=(complexity:number)=>'function f() {\n'+'if (true) {}\n'.repeat(complexity-1)+'}\n';
    await write('.laoban/laoban.yaml','name: cyclomatic-demo\n');
    await write('.laoban/components.yaml','core: {dependsOn: []}\nother: {dependsOn: []}\n');
    await write('a/module.laoban.yaml','name: a\nlanguage: typescript\ncomponent: core\n');
    await write('b/module.laoban.yaml','name: b\nlanguage: typescript\ncomponent: other\n');
    await write('a/src/index.ts',code(13));
    await write('a/test/f.test.ts',code(11));
    await write('b/src/index.ts',code(11));
    const settings='.laoban/metrics.yaml';
    await write(settings,'complexity:\n  cyclomatic-complexity:\n    enforcement: ratchet\n');
    const run=(...args:string[])=>runCli(root,['admin','metrics',...args]);
    const check=()=>run('check','--json');
    const prefix='complexity.cyclomatic-complexity.';
    const uninitialised=await check();
    assert.notEqual(uninitialised.status,0);
    assert.match(uninitialised.stderr,/ratchet uninitialised/);
    const initial=await run('ratchet','--initial');
    assert.equal(initial.status,0,initial.stderr);
    const baseline=await readFile(join(root,settings),'utf8');
    const live=await check();
    assert.equal(live.status,0,live.stderr);
    const report=JSON.parse(live.stdout) as Omit<QualityResult,'evidence'>&{evidence:{complexity:{
        cyclomaticThreshold:number;files:{file:string;functions:{cyclomaticComplexity:number}[]}[];
    }}};
    assert.equal(report.evidence.complexity.cyclomaticThreshold,10);
    assert.equal(report.evidence.complexity.files.find(f=>f.file==='a/src/index.ts')?.functions[0]?.cyclomaticComplexity,13);
    assert.deepEqual(Object.fromEntries(Object.entries(report.metrics).filter(([key])=>key.startsWith(prefix))),{
        [prefix+'production:core']:3,[prefix+'production:other']:1,[prefix+'test:core']:1,[prefix+'test:other']:0
    });
    const text=await run('check','--top','1');
    assert.equal(text.status,0,text.stderr);
    assert.match(text.stdout,/CC EXCESS >10/);
    assert.match(text.stdout,/FN CC >10/);
    assert.match(text.stdout,/13\s+a\/src\/index.ts:1:1 f/);
    // An improvement in production cannot offset a test or other component regression.
    await write('a/src/index.ts',code(12));
    await write('a/test/f.test.ts',code(12));
    const testRegression=await check();
    assert.notEqual(testRegression.status,0);
    assert.match(testRegression.stderr,/cyclomatic-complexity \[test:core\]: actual 2, limit 1/);
    await write('a/test/f.test.ts',code(11));
    await write('b/src/index.ts',code(12));
    const componentRegression=await check();
    assert.notEqual(componentRegression.status,0);
    assert.match(componentRegression.stderr,/cyclomatic-complexity \[production:other\]: actual 2, limit 1/);
    assert.equal(await readFile(join(root,settings),'utf8'),baseline);
    // A new threshold-sized function costs zero; an improvement tightens the excess allowance.
    await write('b/src/index.ts',code(11)+code(10).replace('function f','function g'));
    const improved=await check();
    assert.equal(improved.status,0,improved.stderr);
    const tighten=await run('ratchet','--tighten');
    assert.equal(tighten.status,0,tighten.stderr);
    await write('a/src/index.ts',code(13));
    const regression=await check();
    assert.notEqual(regression.status,0);
    assert.match(regression.stderr,/cyclomatic-complexity \[production:core\]: actual 3, limit 2/);
    // A parse failure blocks enforcement and must not publish partial numeric evidence.
    await write('a/src/bad.ts','function {');
    const incomplete=await check();
    assert.notEqual(incomplete.status,0);
    const bad=JSON.parse(incomplete.stdout) as QualityResult;
    assert.ok(bad.measurements.complexity?.['cyclomatic-complexity']?.errors?.length);
    assert.equal(Object.keys(bad.metrics).some(k=>k.startsWith(prefix)),false);
});
