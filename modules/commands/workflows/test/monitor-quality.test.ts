import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';

// The existing shared fixture is JavaScript; keep a typed boundary for this test.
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
    errors:string[];
    measurements:{architecture:{hexagonal:{errors?:string[]}}};
}
test('monitored architecture is recorded through ordinary quality scripts, but does not enforce debt',async t=>{
    const root=await mkdtemp(join(tmpdir(),'laoban-monitor-'));
    t.after(()=>rm(root,{recursive:true,force:true}));
    const write=async(file:string,text:string)=>{
        const path=join(root,file);await mkdir(dirname(path),{recursive:true});await writeFile(path,text);
    };
    const releaseCli=[process.execPath,...sourcePreload,cli].map(s=>'"'+s+'"').join(' ');
    await write('.laoban/laoban.yaml',JSON.stringify({name:'monitor-demo',parents:['bundles/common'],variables:{releaseCli}}));
    await write('.laoban/bundles/common.yaml',await readFile(join(__dirname,'../../../../.laoban/bundles/common.yaml'),'utf8'));
    await write('.laoban/components.yaml','core: {dependsOn: []}\n');
    await write('a/module.laoban.yaml','name: a\nlanguage: typescript\ncomponent: core\n');
    await write('a/src/index.ts','import fs from "node:fs";\nclass Existing {}');
    const settings='.laoban/metrics.yaml';
    const monitored='architecture:\n  hexagonal:\n    enforcement: monitor\n';
    await write(settings,monitored);
    const run=(...args:string[])=>runCli(root,args);
    const live=await run('admin','metrics','check','--json');
    assert.equal(live.status,0,live.stderr);
    assert.equal(live.stderr,'');
    const actual=JSON.parse(live.stdout) as QualityResult;
    assert.deepEqual(actual.metrics,{'architecture.hexagonal.@workspace':0,'architecture.hexagonal.core':1});
    assert.deepEqual(actual.warnings,[]);
    const recorded=await run('qualityCheck','--build');
    assert.equal(recorded.status,0,recorded.stderr+'\n'+recorded.stdout);
    const archived=JSON.parse(await readFile(join(root,'.laoban/results/quality-metrics.json'),'utf8')) as QualityResult;
    assert.deepEqual(archived.metrics,actual.metrics);
    assert.deepEqual(archived.warnings,[]);
    const history=await run('admin','metrics','--script','qualityCheck','--json');
    assert.equal(history.status,0,history.stderr);
    const rows=(JSON.parse(history.stdout) as {rows:{metrics:Record<string,number>}[]}).rows;
    assert.equal(rows.filter(r=>r.metrics['architecture.hexagonal.core']===1).length,1);
    for(const flag of ['--initial','--tighten','--force']){
        const ratchet=await run('admin','metrics','ratchet',flag);
        assert.equal(ratchet.status,0,ratchet.stderr);
        assert.equal(await readFile(join(root,settings),'utf8'),monitored);
    }
    await write(settings,monitored+'  no-classes:\n    enforcement: gate\n');
    const mixed=await run('admin','metrics','check','--json');
    assert.equal(mixed.status,1);
    const enforced=JSON.parse(mixed.stdout) as QualityResult;
    assert.deepEqual(enforced.errors,['architecture.no-classes [core]: actual 1, limit 0, target 0']);
    assert.deepEqual(enforced.warnings,[]);
    await write(settings,monitored);
    await write('a/src/index.ts','class {');
    const incomplete=await run('admin','metrics','check','--json');
    assert.equal(incomplete.status,0,incomplete.stderr);
    const invalid=JSON.parse(incomplete.stdout) as QualityResult;
    assert.deepEqual(invalid.metrics,{});
    assert.equal(invalid.measurements.architecture.hexagonal.errors?.length,1);
    assert.equal(invalid.warnings.length,1);
    assert.match(incomplete.stderr,/Warning: architecture.hexagonal/);
});
