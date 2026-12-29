import * as nodePaths from 'node:path';
const testPaths={...nodePaths,windowsIsAbsolute:nodePaths.win32.isAbsolute};
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,readdir,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,dirname} from 'node:path';
import {createRequire} from 'node:module';
import {runCli} from '../test-support/cli-fixture.mjs';
const require=createRequire(import.meta.url);
const {nativeCommandServices}=require('../test-support/commands.cjs');
const {decodeDocument,standardFileFormats}=require('@laoban/config-discovery');
const {valueOrThrow}=require('@laoban/errors');
const pin=['--pnpm-version','11.25.0'];
const options=[...pin,'--test-runner','jest','--scripts','custom'];
async function fixture(t){
    const root=await mkdtemp(join(tmpdir(),'laoban-migration-all-'));
    t.after(()=>rm(root,{recursive:true,force:true}));
    const put=async(path,data)=>{const dest=join(root,path);await mkdir(dirname(dest),{recursive:true});await writeFile(dest,typeof data==='string'?data:JSON.stringify(data));};
    const doc=async path=>valueOrThrow(decodeDocument(testPaths,path,await readFile(join(root,path)),standardFileFormats(require('@laoban/yaml-format').yamlFileFormat)));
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
    assert.equal(plan.stages.packageManager.rootTemplate,'.laoban/templates/workspace');
    assert.deepEqual(plan.stages.packageManager.buildPermissionsAdded,['@parcel/watcher','esbuild']);
    assert.ok(plan.stages.templates.files.every(f=>f.target.startsWith('.laoban/templates/')));
    assert.equal(plan.stages.generate.modules.length,3);
    assert.equal(plan.stages.status.summary.errors,0);
    assert.equal(plan.stages.status.readiness.state,'ready-for-verification');
    assert.equal(plan.stages.status.legacyCleanup,'pending');
    assert.equal(plan.stages.packageManager.versionSource,'explicit');
    assert.ok(!plan.stages.project.warnings.some(w=>w.includes('Run admin migration package-manager')));
    assert.ok(!plan.stages.packageManager.warnings.some(w=>w.includes('run Laoban 2 update')));
    assert.equal(plan.stages.status.packageManager.rootFiles.manifest,'managed');
    assert.ok(!plan.stages.status.diagnostics.some(d=>d.code==='package-manager-incompatibility'));
    assert.deepEqual(plan.stages.packageManager.exoticSubdepsAllowed.map(d=>d.dependency),['xlsx']);
    const full=await success(f.run([...options,'--dryRun','--full','--clip'],{copyToClipboard:async s=>{copied=s;}}));
    assert.equal(copied,full.stdout);assert.match(full.stdout,/no files written/);assert.match(full.stdout,/modules\/b\/package.json/);
    assert.match(full.stdout,/Legacy scripts: 1 migrated, 1 omitted/);assert.match(full.stdout,/omit script other/);
    assert.match(full.stdout,/Migration status: Ready for verification/);assert.match(full.stdout,/Legacy cleanup: Pending/);
    assert.match(full.stdout,/Version source: --pnpm-version/);
    assert.match(full.stdout,/allow @parcel\/watcher \(migration default\)/);
    assert.match(full.stdout,/allow esbuild \(migration default\)/);
    assert.match(full.stdout,/Exotic dependency compatibility: blockExoticSubdeps: false/);
    assert.doesNotMatch(full.stdout,/Run admin migration package-manager|run Laoban 2 update|Run with --diagnostics/);
    assert.deepEqual(await snapshot(f.root),before);
    const applied=JSON.parse((await success(f.run([...options,'--json']))).stdout);
    plan.dryRun=false;for(const stage of ['convert','templates','project','packageManager','development'])plan.stages[stage].dryRun=false;
    assert.deepEqual(applied,plan);
    assert.deepEqual(JSON.parse((await success(runCli(f.root,['admin','migration','status','--json']))).stdout),applied.stages.status);
    assert.equal((await f.doc('modules/a/package.json')).version,'2.3.4');
    assert.equal((await f.doc('modules/b/package.json')).dependencies.a,'workspace:*');
    assert.equal((await f.doc('modules/b/package.json')).dependencies.xlsx,'https://example.org/xlsx.tgz');
    assert.equal((await f.doc('package.json')).packageManager,'pnpm@11.25.0');
    const expectedBuildPermissions={'@parcel/watcher':true,esbuild:true};
    assert.deepEqual((await f.doc('pnpm-workspace.yaml')).allowBuilds,expectedBuildPermissions);
    assert.deepEqual((await f.doc('.laoban/templates/workspace/pnpm-workspace.yaml')).allowBuilds,expectedBuildPermissions);
    const after=await snapshot(f.root);
    assert.equal((await f.doc('.laoban/laoban.yaml')).templates,'templates');
    assert.ok(after['.laoban/templates/node/template.yaml']);
    assert.ok(after['.laoban/templates/workspace/template.yaml']);
    assert.ok(!Object.keys(after).some(p=>p.startsWith('.laoban/templates2')));
    for(const path of Object.keys(before).filter(p=>!['package.json','modules/a/package.json'].includes(p)))assert.equal(after[path],before[path],path);
    const update=JSON.parse((await success(runCli(f.root,['update','--dry-run','--json']))).stdout);
    assert.ok(update.modules.every(m=>m.files.every(f=>f.action==='unchanged')));
    await failure(f.run([...options,'--complete']),/unknown option/i);
    assert.deepEqual(await snapshot(f.root),after);
});
test('all produces the same bytes as the individual stages followed by ordinary update',async t=>{
    const a=await fixture(t),b=await fixture(t);
    await success(a.run(options));
    for(const [stage,args] of [['convert',[]],['templates',[]],['project',['--test-runner','jest','--scripts','custom']],['package-manager',pin],['development',[]]])
        await success(runCli(b.root,['admin','migration',stage,...args]));
    await success(runCli(b.root,['update']));
    assert.deepEqual(await snapshot(a.root),await snapshot(b.root));
});
test('later preflight failures leave even earlier stages unwritten',async t=>{
    for(const [name,setup,pattern] of [
        ['no pin',async()=>{},/stage package-manager failed.*no files written/s],
        ['unsupported selector',f=>f.put('package.json',{name:'demo',resolutions:{'parent/child':'2'}}),/stage package-manager failed.*no files written/s],
        ['invalid task initialization',f=>f.put('.laoban/init.yaml',{prompt:'${unknown}'}),/stage development failed.*no files written/s],
        ['bad generation',f=>f.put('templates/node/package.json',{name:'${packageDetails.name}',version:'${properties.missing}'}),/stage generate failed.*no files written/s],
        ['directory target',async f=>{await rm(join(f.root,'modules/a/package.json'));await mkdir(join(f.root,'modules/a/package.json'));},/stage (generate|package-manager) failed.*no files written/s]
    ])await t.test(name,async t=>{
        const f=await fixture(t);await setup(f);
        const before=await snapshot(f.root);
        for(const flags of [[],['--dry-run']]){
            const result=await failure(f.run([...(name==='no pin'?[]:pin),...flags],{discoverPnpmVersion:async()=>undefined}),pattern);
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

test('all discovers the installed version once per attempt and reports it without an explicit pin',async t=>{
    const f=await fixture(t);const before=await snapshot(f.root);let probes=0;
    const overrides={discoverPnpmVersion:async()=>{probes++;return '12.30.1';}};
    const preview=JSON.parse((await success(f.run(['--dry-run','--json'],overrides))).stdout);
    assert.equal(preview.stages.packageManager.versionSource,'installed');
    assert.equal(preview.stages.packageManager.packageManager,'pnpm@12.30.1');assert.equal(probes,1);
    assert.deepEqual(await snapshot(f.root),before);
    const applied=await success(f.run([],overrides));assert.equal(probes,2);
    assert.match(applied.stdout,/Version source: locally installed pnpm/);
    assert.doesNotMatch(applied.stdout,/Run admin migration package-manager|run Laoban 2 update|Run with --diagnostics/);
    assert.match(applied.stdout,/Exotic dependency compatibility: blockExoticSubdeps: false/);
    assert.match(applied.stdout,/modules\/b: dependencies.xlsx = https:\/\/example.org\/xlsx.tgz/);
    assert.equal((await f.doc('package.json')).packageManager,'pnpm@12.30.1');
});
test('readiness follows the filesystem, including stale generation, missing metadata and version conflicts',async t=>{
    const f=await fixture(t);
    const status=async()=>JSON.parse((await success(runCli(f.root,['admin','migration','status','--json']))).stdout);
    assert.equal((await status()).readiness.state,'not-started');
    await success(runCli(f.root,['admin','migration','convert']));
    assert.equal((await status()).readiness.state,'blocked'); // orphan V2 descriptors
    await success(runCli(f.root,['admin','migration','templates']));
    const project=await success(runCli(f.root,['admin','migration','project']));
    assert.match(project.stdout,/Run admin migration package-manager/);
    assert.equal((await status()).readiness.state,'incomplete');
    const pm=await success(runCli(f.root,['admin','migration','package-manager',...pin]));
    assert.match(pm.stdout,/run Laoban 2 update/);
    await success(runCli(f.root,['admin','migration','development']));
    let s=await status();assert.equal(s.readiness.state,'incomplete');
    assert.ok(s.readiness.pendingFiles.includes('modules/b/package.json'));
    const before=await snapshot(f.root);await success(runCli(f.root,['admin','migration','status','--full']));assert.deepEqual(await snapshot(f.root),before);
    await success(runCli(f.root,['update']));s=await status();
    assert.equal(s.readiness.state,'ready-for-verification');assert.equal(s.legacyCleanup,'pending');
    const deliveryPath=join(f.root,'.laoban/AI_DELIVERY.md'),initPath=join(f.root,'.laoban/init.yaml');
    const deliveryBytes=await readFile(deliveryPath),initBytes=await readFile(initPath);
    await rm(deliveryPath);await rm(initPath);
    s=await status();
    assert.deepEqual(s.readiness,{state:'incomplete',pendingFiles:[],reasons:[
        '.laoban/init.yaml is missing','.laoban/AI_DELIVERY.md is missing',
        'Run laoban admin migration development to supply missing development configuration.'
    ]});
    await mkdir(initPath);
    assert.deepEqual((await status()).readiness,{state:'blocked',pendingFiles:[],reasons:['.laoban/init.yaml: expected an ordinary file']});
    await rm(initPath,{recursive:true});await writeFile(initPath,initBytes);
    // Generation drift takes precedence over missing development configuration.
    await f.put('modules/a/package.json',{name:'stale'});
    await rm(join(f.root,'modules/b/package.json'));
    s=await status();assert.equal(s.readiness.state,'incomplete');
    assert.deepEqual(s.readiness.pendingFiles,['modules/a/package.json','modules/b/package.json']);
    assert.deepEqual(s.readiness.reasons,['Run laoban admin update to generate or refresh planned files.']);
    await writeFile(deliveryPath,deliveryBytes);
    const report=await success(runCli(f.root,['admin','migration','status','--full']));
    assert.match(report.stdout,/Files awaiting generation: 2/);assert.match(report.stdout,/modules\/b\/package.json/);
    await success(runCli(f.root,['update']));
    await rm(join(f.root,'pnpm-workspace.yaml'));s=await status();
    assert.equal(s.readiness.state,'incomplete');assert.deepEqual(s.readiness.pendingFiles,['pnpm-workspace.yaml']);assert.match(s.readiness.reasons.join(' '),/laoban admin update/);
    await success(runCli(f.root,['update']));
    await f.put('version.txt','9.9.9');assert.equal((await status()).readiness.state,'blocked');
    await f.put('version.txt','2.3.4');assert.equal((await status()).readiness.state,'ready-for-verification');
    for(const path of ['laoban.json','version.txt','yarn.lock','modules/a/package.details.json','modules/b/package.details.json','templates'])
        await rm(join(f.root,path),{recursive:true});
    s=await status();assert.equal(s.status,'new-only');assert.equal(s.readiness.state,'not-applicable');assert.equal(s.legacyCleanup,'not-detected');
});

test('all preserves explicit blocking policy and reports unresolved exotic dependencies',async t=>{
    const f=await fixture(t);
    await f.put('pnpm-workspace.yaml',{packages:['modules/*'],blockExoticSubdeps:true});
    const before=await snapshot(f.root);
    const preview=JSON.parse((await success(f.run([...options,'--dry-run','--json']))).stdout);
    assert.deepEqual(preview.stages.packageManager.exoticSubdepsAllowed,[]);
    assert.ok(preview.stages.status.diagnostics.some(d=>d.code==='package-manager-incompatibility'&&d.dependency==='xlsx'));
    assert.deepEqual(await snapshot(f.root),before);
    await success(f.run(options));
    assert.equal((await f.doc('pnpm-workspace.yaml')).blockExoticSubdeps,true);
    assert.equal((await f.doc('.laoban/templates/workspace/pnpm-workspace.yaml')).blockExoticSubdeps,true);
    assert.doesNotMatch(await readFile(join(f.root,'pnpm-workspace.yaml'),'utf8'),/# Added by Laoban migration/);
});

test('migration installs compilation defaults, reports React and Vite, and safely repairs prior conversion',async t=>{
    const f=await fixture(t);
    const {migrateTemplateText}=require('../src/migration-templates.ts');
    const {convertLegacyModule}=require('../src/migration-convert.ts');
    const {valueOrThrow}=require('@laoban/errors');
    await f.put('laoban.json',{name:'demo',templates:{node:'templates/node',react:'templates/react'}});
    await f.put('package.json',{name:'demo',private:true,packageManager:'yarn@4.0.0',workspaces:['modules/*'],devDependencies:{'typescript-publish':'npm:typescript@5.9.3'}});
    const sources={node:{name:'${packageDetails.name}',scripts:{test:'echo test'}},react:{name:'${packageDetails.name}',scripts:{test:'echo test'}}};
    for(const name of Object.keys(sources)){
        await f.put('templates/'+name+'/.template.json',{files:{'package.json':{templated:'${}',postProcess:'packageJson()'},'tsconfig.json':{}}});
        await f.put('templates/'+name+'/package.json',sources[name]);
        await f.put('templates/'+name+'/tsconfig.json',{compilerOptions:{noEmit:name==='react'}});
    }
    const app={name:'app',template:'react',packageJson:{scripts:{build:'tsc --noEmit && vite build'}}};
    await f.put('modules/app/package.details.json',app);
    await f.put('modules/react/package.details.json',{name:'react',template:'react'});
    await f.put('modules/custom/package.details.json',{name:'custom',template:'react',packageJson:{scripts:{build:'custom build'}}});
    const apply=async()=>success(f.run([...pin,'--json']));
    await apply();
    assert.match((await f.doc('modules/a/package.json')).scripts.build,/node "\.\.\/\.\.\/node_modules\/typescript-publish\/bin\/tsc".*--noEmitOnError.*tsc-results.txt/);
    assert.equal((await f.doc('modules/react/package.json')).scripts.build,'tsc --noEmit --pretty false --diagnostics > tsc-results.txt 2>&1');
    assert.equal((await f.doc('modules/app/package.json')).scripts.build,'tsc --noEmit --pretty false --diagnostics > tsc-results.txt 2>&1 && vite build');
    assert.equal((await f.doc('modules/custom/package.json')).scripts.build,'custom build');
    // Restore precisely the earlier converter's output, including an old
    // module override. A stale generated manifest must not hide the defect.
    await f.put('.laoban/templates/node/package.json',migrateTemplateText(JSON.stringify(sources.node),true));
    await f.put('modules/app/module.laoban.yaml','# Keep this comment\n'+JSON.stringify(valueOrThrow(convertLegacyModule('app',app))));
    const status=async()=>JSON.parse((await success(runCli(f.root,['admin','migration','status','--json']))).stdout);
    const blocked=await status();assert.equal(blocked.readiness.state,'blocked');assert.match(blocked.readiness.reasons.join(' '),/build script/);
    const repair=async(stage,...args)=>success(runCli(f.root,['admin','migration',stage,'--json',...args]));
    for(const stage of ['convert','templates']){
        const preview=JSON.parse((await repair(stage,'--dry-run')).stdout);
        assert.ok(preview.files.some(x=>x.action==='replace'));
        const repaired=JSON.parse((await repair(stage)).stdout);
        assert.ok(repaired.files.some(x=>x.action==='replace'));
        const repeat=JSON.parse((await repair(stage)).stdout);
        assert.ok(repeat.files.every(x=>x.action==='unchanged'));
    }
    await success(runCli(f.root,['update']));
    assert.equal((await status()).readiness.state,'ready-for-verification');
    assert.match(await readFile(join(f.root,'modules/app/module.laoban.yaml'),'utf8'),/Keep this comment/);
    // A user-modified template is neither the old conversion nor the new one.
    await f.put('.laoban/templates/node/package.json','{"scripts":{"build":"my customised build"}}');
    const rejected=await runCli(f.root,['admin','migration','templates']);assert.notEqual(rejected.status,0);assert.match(rejected.stderr,/leaving it untouched/);
    assert.equal((await f.doc('.laoban/templates/node/package.json')).scripts.build,'my customised build');
});
