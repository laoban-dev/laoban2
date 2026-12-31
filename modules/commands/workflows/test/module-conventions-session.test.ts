import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';

const {runCli,sourcePreload}=require('../test-support/cli-fixture.mjs') as {
    runCli:(root:string,args:string[])=>Promise<{status:number;stdout:string;stderr:string}>;
    sourcePreload:readonly string[];
};

test('ordinary check enforces module conventions across the workspace and records evidence',async t=>{
    const root=await mkdtemp(join(tmpdir(),'laoban-conventions-session-'));
    t.after(()=>rm(root,{recursive:true,force:true}));
    const write=async(file:string,content:string)=>{
        const path=join(root,file);await mkdir(dirname(path),{recursive:true});await writeFile(path,content);
    };
    const put=(file:string,content:unknown)=>write(file,JSON.stringify(content));
    const releaseCli=[process.execPath,...sourcePreload,join(__dirname,'../test-support/entry.cjs')].map(s=>'"'+s+'"').join(' ');
    const common=await readFile(join(__dirname,'../../../../.laoban/bundles/common.yaml'),'utf8');
    await write('.laoban/bundles/common.yaml',common.replace('global:pnpm laoban admin metrics --script test --session current','global:echo test summary'));
    await put('.laoban/laoban.yaml',{name:'demo',parents:['bundles/common'],variables:{releaseCli},
        scripts:{compile:{script:'global:echo compile'},test:{script:'global:echo test'}},
        architecture:{requireComponent:true,requiredModuleFiles:['README.md']}});
    await put('.laoban/components.yaml',{core:{dependsOn:[],directories:['core']}});
    await put('.laoban/metrics.yaml',{architecture:{membership:{enforcement:'gate'},
        'component-ownership':{enforcement:'gate'},'required-module-files':{enforcement:'gate'}}});
    await put('core/module.laoban.yaml',{name:'core',component:'core'});
    await write('core/README.md','');
    const run=(...args:string[])=>runCli(root,args);
    const read=async()=>JSON.parse(await readFile(join(root,'.laoban/results/quality-metrics.json'),'utf8'));
    const good=await run('check','--build');
    assert.equal(good.status,0,good.stdout+'\n'+good.stderr);
    const passing=await read();
    assert.equal(passing.metrics['architecture.component-ownership.core'],0);
    assert.equal(passing.metrics['architecture.required-module-files.core'],0);
    await put('other/module.laoban.yaml',{name:'other',component:'core',role:'test'});
    const bad=await run('check','--build','--module','^core$');
    assert.equal(bad.status,1,bad.stdout+'\n'+bad.stderr);
    const evidence=await read();
    assert.equal(evidence.status,false);
    assert.equal(evidence.metrics['architecture.component-ownership.core'],1);
    assert.equal(evidence.metrics['architecture.required-module-files.core'],1);
    assert.deepEqual(evidence.evidence.architecture.violations.map((v:{module:string;code:string})=>[v.module,v.code]),
        [['other','misplaced-module'],['other','missing-module-file']]);
    const history=await run('admin','metrics','--script','qualityCheck','--json');
    assert.equal(history.status,0,history.stderr);
    const rows=JSON.parse(history.stdout).rows as {metrics:Record<string,number>}[];
    assert.ok(rows.some(row=>row.metrics['architecture.component-ownership.core']===1&&
        row.metrics['architecture.required-module-files.core']===1));
});
