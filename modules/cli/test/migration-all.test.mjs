import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,readdir,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,dirname} from 'node:path';
import {createRequire} from 'node:module';
import {runCli} from '../test-support/cli-fixture.mjs';
const require=createRequire(import.meta.url);
const {nativeCommandServices}=require('../src/commands');
const {decodeDocument,standardFileFormats}=require('@laoban/config-discovery');
const {valueOrThrow}=require('@laoban/errors');
const pin=['--pnpm-version','11.25.0'];
const options=[...pin,'--test-runner','jest','--scripts','custom'];
async function fixture(t){
    const root=await mkdtemp(join(tmpdir(),'laoban-migration-all-'));
    t.after(()=>rm(root,{recursive:true,force:true}));
    const put=async(path,data)=>{const dest=join(root,path);await mkdir(dirname(dest),{recursive:true});await writeFile(dest,typeof data==='string'?data:JSON.stringify(data));};
    const doc=async path=>valueOrThrow(decodeDocument(path,await readFile(join(root,path)),standardFileFormats()));
    const run=(args=[],overrides={})=>runCli(root,['admin','migration','all',...args],overrides);
    await put('laoban.json',{name:'demo',templates:{node:'templates/node'},properties:{external:'^2.0.0'},scripts:{custom:{description:'Custom',commands:['echo custom']},other:{description:'Old',commands:['echo old']}}});
    await put('version.txt','2.3.4');
    await put('templates/node/.template.json',{files:{'package.json':{templated:'${}',postProcess:'packageJson()'}}});
    await put('templates/node/package.json',{name:'${packageDetails.name}',version:'${version}',dependencies:{external:'${properties.external}'},scripts:{build:'echo build',test:'echo test'}});
    await put('modules/a/package.details.json',{name:'a',template:'node',packageJson:{private:true}});
    await put('modules/b/package.details.json',{name:'b',template:'node',links:['a'],packageJson:{dependencies:{xlsx:'https://example.org/xlsx.tgz'}}});
    await put('modules/a/package.json',{name:'a',version:'0.0.0'});
    await put('package.json',{name:'demo',private:true,packageManager:'yarn@4.0.0',workspaces:['modules/*']});
    await put('yarn.lock','old lock');
    return {root,put,doc,run};
}
async function snapshot(root){
    const result={};
    async function walk(dir){
        for(const e of await readdir(join(root,dir),{withFileTypes:true})){
            const p=dir?dir+'/'+e.name:e.name;
            if(e.isDirectory()){result[p]='directory';await walk(p);}
            else if(e.isFile())result[p]=(await readFile(join(root,p))).toString('base64');
            else result[p]='nonordinary';
        }
    }
    await walk('');return result;
}
const success=async promise=>{const r=await promise;assert.equal(r.status,0,r.stderr);return r;};
const failure=async(promise,pattern)=>{const r=await promise;assert.notEqual(r.status,0);assert.match(r.stderr,pattern);return r;};
test('all previews the entire fresh V1 migration, generates managed files and matches actual status',async t=>{
    const f=await fixture(t);const before=await snapshot(f.root);
    let copied;
    const preview=await success(f.run([...options,'--dry-run','--json','--clip','-d',join(f.root,'modules/a')],{copyToClipboard:async s=>{copied=s;}}));
    assert.equal(copied,preview.stdout);
    assert.deepEqual(await snapshot(f.root),before);
    const plan=JSON.parse(preview.stdout);
    assert.equal(plan.dryRun,true);assert.ok(plan.writeCount>10);
    assert.equal(plan.stages.convert.modules.create,2);
    assert.deepEqual(plan.stages.project.migratedScripts,['custom']);
    assert.deepEqual(plan.stages.project.omittedScripts,['other']);
    assert.equal(plan.stages.project.testRunner,'jest');
    assert.equal(plan.stages.packageManager.packageManager,'pnpm@11.25.0');
    assert.equal(plan.stages.generate.modules.length,3);
    assert.equal(plan.stages.status.summary.errors,0);
    assert.equal(plan.stages.status.packageManager.rootFiles.manifest,'managed');
    assert.ok(plan.stages.status.diagnostics.some(d=>d.code==='package-manager-incompatibility'));
    const full=await success(f.run([...options,'--dryRun','--full','--clip'],{copyToClipboard:async s=>{copied=s;}}));
    assert.equal(copied,full.stdout);assert.match(full.stdout,/no files written/);assert.match(full.stdout,/modules\/b\/package.json/);
    assert.match(full.stdout,/Legacy scripts: 1 migrated, 1 omitted/);assert.match(full.stdout,/omit script other/);
    assert.deepEqual(await snapshot(f.root),before);
    const applied=JSON.parse((await success(f.run([...options,'--json']))).stdout);
    plan.dryRun=false;for(const stage of ['convert','templates','project','packageManager'])plan.stages[stage].dryRun=false;
    assert.deepEqual(applied,plan);
    assert.deepEqual(JSON.parse((await success(runCli(f.root,['admin','migration','status','--json']))).stdout),applied.stages.status);
    assert.equal((await f.doc('modules/a/package.json')).version,'2.3.4');
    assert.equal((await f.doc('modules/b/package.json')).dependencies.a,'workspace:*');
    assert.equal((await f.doc('modules/b/package.json')).dependencies.xlsx,'https://example.org/xlsx.tgz');
    assert.equal((await f.doc('package.json')).packageManager,'pnpm@11.25.0');
    const after=await snapshot(f.root);
    for(const path of Object.keys(before).filter(p=>!['package.json','modules/a/package.json'].includes(p)))assert.equal(after[path],before[path],path);
    const update=JSON.parse((await success(runCli(f.root,['update','--dry-run','--json']))).stdout);
    assert.ok(update.modules.every(m=>m.files.every(f=>f.action==='unchanged')));
    await failure(f.run([...options,'--complete']),/unknown option/i);
    assert.deepEqual(await snapshot(f.root),after);
});
test('all produces the same bytes as the individual stages followed by ordinary update',async t=>{
    const a=await fixture(t),b=await fixture(t);
    await success(a.run(options));
    for(const [stage,args] of [['convert',[]],['templates',[]],['project',['--test-runner','jest','--scripts','custom']],['package-manager',pin]])
        await success(runCli(b.root,['admin','migration',stage,...args]));
    await success(runCli(b.root,['update']));
    assert.deepEqual(await snapshot(a.root),await snapshot(b.root));
});
test('later preflight failures leave even earlier stages unwritten',async t=>{
    for(const [name,setup,pattern] of [
        ['no pin',async()=>{},/stage package-manager failed.*no files written/s],
        ['unsupported selector',f=>f.put('package.json',{name:'demo',resolutions:{'parent/child':'2'}}),/stage package-manager failed.*no files written/s],
        ['bad generation',f=>f.put('templates/node/package.json',{name:'${packageDetails.name}',version:'${properties.missing}'}),/stage generate failed.*no files written/s],
        ['directory target',async f=>{await rm(join(f.root,'modules/a/package.json'));await mkdir(join(f.root,'modules/a/package.json'));},/stage (generate|package-manager) failed.*no files written/s]
    ])await t.test(name,async t=>{
        const f=await fixture(t);await setup(f);
        const before=await snapshot(f.root);
        for(const flags of [[],['--dry-run']]){
            const result=await failure(f.run([...(name==='no pin'?[]:pin),...flags]),pattern);
            assert.doesNotMatch(result.stdout,/Writes applied/);
            assert.deepEqual(await snapshot(f.root),before);
        }
    });
});
test('all can resume from converted descriptors and templates without rewriting originals',async t=>{
    const f=await fixture(t);
    await success(runCli(f.root,['admin','migration','convert']));
    await success(runCli(f.root,['admin','migration','templates']));
    const before=await snapshot(f.root);
    const r=JSON.parse((await success(f.run([...options,'--json']))).stdout);
    assert.equal(r.stages.convert.modules.unchanged,2);
    assert.ok(r.stages.templates.files.every(f=>f.action==='unchanged'));
    const after=await snapshot(f.root);
    for(const p of Object.keys(before).filter(p=>!['package.json','modules/a/package.json'].includes(p)))assert.equal(after[p],before[p],p);
});
test('all detects a changed source before replaying any writes',async t=>{
    const f=await fixture(t);
    const native=nativeCommandServices(()=>{},()=>{});
    let changed=false;
    await failure(f.run(options,{loadProposedMigrationWorkspace:async(...args)=>{
        const result=await native.loadProposedMigrationWorkspace(...args);
        if(!changed){changed=true;await f.put('version.txt','9.9.9');}
        return result;
    }}),/Migration plan is stale: source changed: .*version.txt/);
    assert.equal(changed,true);
    const after=await snapshot(f.root);
    assert.equal(after['version.txt'],Buffer.from('9.9.9').toString('base64'));
    assert.equal(after['.laoban'],undefined);
});
test('all reports an I/O error during replay with the stage and prior writes',async t=>{
    const f=await fixture(t);const native=nativeCommandServices(()=>{},()=>{}).packageManagerMigrationAccess(f.root);
    await failure(f.run(options,{packageManagerMigrationAccess:()=>({...native,write:async(path,...args)=>{
        if(path==='package.json')throw Error('simulated I/O failure');
        return native.write(path,...args);
    }})}),/Migration apply failed in package-manager at package.json \(already written: .*module.laoban.yaml.*\); use Git to inspect or revert:.*simulated I\/O failure/s);
    assert.equal((await f.doc('package.json')).packageManager,'yarn@4.0.0');
    assert.equal((await f.doc('modules/a/module.laoban.yaml')).name,'a');
});
test('all rejects writes across a newly planned nested module boundary',async t=>{
    const f=await fixture(t);
    await f.put('modules/a/nested/package.details.json',{name:'nested',template:'node'});
    await f.put('templates/node/.template.json',{files:[
        {file:'package.json',templated:'${}',postProcess:'packageJson()'},
        {file:'seed.txt',target:'nested/seed.txt'}
    ]});
    await f.put('templates/node/seed.txt','seed');
    const before=await snapshot(f.root);
    await failure(f.run(options),/Planned nested ownership boundary: modules\/a\/nested/);
    assert.deepEqual(await snapshot(f.root),before);
});
test('all detects a new directory entry before any planned write',async t=>{
    const f=await fixture(t);const native=nativeCommandServices(()=>{},()=>{});
    let changed=false;
    await failure(f.run(options,{loadProposedMigrationWorkspace:async(...args)=>{
        const result=await native.loadProposedMigrationWorkspace(...args);
        if(!changed){changed=true;await f.put('modules/new/package.details.json',{name:'new',template:'node'});}
        return result;
    }}),/Migration plan is stale: directory changed: .*modules/);
    const after=await snapshot(f.root);
    assert.equal(after['.laoban'],undefined);
    assert.ok(after['modules/new/package.details.json']);
});
