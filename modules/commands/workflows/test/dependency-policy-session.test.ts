import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';

const {runCli,sourcePreload}=require('../test-support/cli-fixture.mjs') as {
    runCli:(root:string,args:string[])=>Promise<{status:number;stdout:string;stderr:string}>;
    sourcePreload:readonly string[];
};

test('ordinary check preserves selected component graph and failed role gate in session evidence',async t=>{
    const root=await mkdtemp(join(tmpdir(),'laoban-dependency-session-'));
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
        architecture:{roles:['library','fixture'],requireRole:true,requireComponent:true,
            roleDependencies:{library:['library'],fixture:['library','fixture']},componentGraph:{excludeRoles:['fixture']}}});
    await put('.laoban/components.yaml',{core:{dependsOn:[]},tests:{dependsOn:[]}});
    await put('.laoban/metrics.yaml',{architecture:{membership:{enforcement:'gate'},components:{enforcement:'gate'},
        'role-dependency':{enforcement:'gate'}}});
    await put('core/module.laoban.yaml',{name:'core',component:'core',role:'library'});
    await put('fixture/module.laoban.yaml',{name:'fixture',component:'tests',role:'fixture',devLinks:['core']});
    const run=(...args:string[])=>runCli(root,args);
    const read=async()=>JSON.parse(await readFile(join(root,'.laoban/results/quality-metrics.json'),'utf8'));
    const good=await run('check','--build');
    assert.equal(good.status,0,good.stdout+'\n'+good.stderr);
    assert.equal((await read()).metrics['architecture.components.tests'],0);
    await put('other/module.laoban.yaml',{name:'other',component:'core',role:'library',peerLinks:['fixture']});
    const bad=await run('check','--build','--module','^core$');
    assert.equal(bad.status,1,bad.stdout+'\n'+bad.stderr);
    const evidence=await read();
    assert.equal(evidence.status,false);
    assert.equal(evidence.metrics['architecture.components.core'],0);
    assert.equal(evidence.metrics['architecture.role-dependency.core'],1);
    assert.equal(evidence.evidence.architecture.violations[0].module,'other');
    const history=await run('admin','metrics','--script','qualityCheck','--json');
    assert.equal(history.status,0,history.stderr);
    const rows=JSON.parse(history.stdout).rows as {metrics:Record<string,number>}[];
    assert.ok(rows.some(row=>row.metrics['architecture.role-dependency.core']===1));
});
