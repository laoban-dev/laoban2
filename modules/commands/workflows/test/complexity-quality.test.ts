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
    assert.deepEqual(actual.evidence.complexity?.files.map(f=>[f.file,f.category]),[
        ['a/src/index.ts','production'],['a/test/f.test.ts','test']
    ]);
    const recorded=await run('qualityCheck','--build');
    assert.equal(recorded.status,0,recorded.stderr+'\n'+recorded.stdout);
    const archived=JSON.parse(await readFile(join(root,'.laoban/results/quality-metrics.json'),'utf8')) as QualityResult;
    assert.deepEqual(archived.metrics,actual.metrics);
    const history=await run('admin','metrics','--script','qualityCheck','--json');
    assert.equal(history.status,0,history.stderr);
    const rows=(JSON.parse(history.stdout) as {rows:{metrics:Record<string,number>}[]}).rows;
    assert.equal(rows.filter(r=>r.metrics['complexity.if-statements.production:core']===11).length,1);
    const ratchet=await run('admin','metrics','ratchet','--tighten');
    assert.equal(ratchet.status,0,ratchet.stderr);
    assert.equal(await readFile(join(root,settings),'utf8'),monitored);
    await write('a/src/bad.ts','function {');
    const incomplete=await run('admin','metrics','check','--json');
    assert.equal(incomplete.status,0,incomplete.stderr);
    const invalid=JSON.parse(incomplete.stdout) as QualityResult;
    assert.equal(Object.keys(invalid.metrics).some(k=>k.startsWith('complexity.')),false);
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
