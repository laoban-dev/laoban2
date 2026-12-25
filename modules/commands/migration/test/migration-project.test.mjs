import * as nodePaths from 'node:path';
const testPaths={...nodePaths,windowsIsAbsolute:nodePaths.win32.isAbsolute};
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,readdir,rm,symlink,access,rename} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,dirname} from 'node:path';
import {createRequire} from 'node:module';
import {runCli} from '../test-support/cli-fixture.mjs';
const require=createRequire(import.meta.url);
const {decodeDocument,standardFileFormats}=require('@laoban/config-discovery');
const {valueOrThrow,value}=require('@laoban/errors');
const formats=standardFileFormats(require('@laoban/yaml-format').yamlFileFormat);
const target='.laoban/laoban.yaml';
async function fixture(t,legacy={}){
    const root=await mkdtemp(join(tmpdir(),'laoban-project-migration-'));
    t.after(()=>rm(root,{recursive:true,force:true}));
    const put=async(path,data)=>{const dest=join(root,path);await mkdir(dirname(dest),{recursive:true});await writeFile(dest,typeof data==='string'?data:JSON.stringify(data));};
    const read=path=>readFile(join(root,path));
    const doc=async path=>valueOrThrow(decodeDocument(testPaths,path,await read(path),formats));
    const run=(args=[],overrides={},registry)=>runCli(root,['admin','migration','project',...args],overrides,registry);
    await put('laoban.json',legacy);
    return {root,put,read,doc,run};
}
const success=async promise=>{const r=await promise;assert.equal(r.status,0,r.stderr);return r;};
const missing=(f,path)=>assert.rejects(access(join(f.root,path)));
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
const setupTemplates=async(f)=>{
    await f.put('templates/node/.template.json',{files:{'package.json':{templated:'${}',postProcess:'packageJson()'}}});
    await f.put('templates/node/package.json',{name:'${packageDetails.name}',version:'${version}',dependencies:{external:'${properties.external}'},scripts:{build:'echo build',test:'echo test'}});
    await f.put('a/package.details.json',{name:'a',template:'node',guards:{test:true},packageJson:{private:true}});
    await f.put('version.txt','2.3.4');
    await success(runCli(f.root,['admin','migration','convert']));
    await success(runCli(f.root,['admin','migration','templates']));
};
test('project migration integrates with previous stages and standard V2 script planning; dry-run, tee, idempotency, unchanged originals',async t=>{
    const f=await fixture(t,{name:'demo',description:'project description',templates:{node:'templates/node'},parents:['parents/base.json'],properties:{external:'^2.0.0',jest:'^30.0.0'},scripts:{custom:{description:'Custom',commands:['echo custom']},compile:{description:'Old',commands:['echo old']}},defaultEnv:{TOKEN:'not-in-report'},throttle:4,packageManager:'yarn',customField:'not-in-report'});
    await f.put('parents/base.json',{properties:{external:'^1.0.0',license:'MIT',nested:{a:1}},scripts:{other:{description:'Other',commands:['echo other']}}});
    await setupTemplates(f);
    const before=await snapshot(f.root);
    let copied;
    const preview=await success(f.run(['--dry-run','--full','--json','--clip','-d',join(f.root,'a')],{copyToClipboard:async s=>{copied=s;}}));
    assert.equal(copied,preview.stdout);assert.doesNotMatch(preview.stdout,/not-in-report/);
    const plan=JSON.parse(preview.stdout);
    assert.equal(plan.testRunner,'jest');assert.deepEqual(plan.omittedScripts,['compile','custom','other']);assert.deepEqual(plan.migratedScripts,[]);
    assert.deepEqual(plan.templates,['node']);assert.equal(plan.files.length,6);assert.ok(plan.files.every(x=>x.action==='create'));
    assert.ok(plan.warnings.some(w=>w.includes('defaultEnv.TOKEN')));assert.ok(plan.warnings.some(w=>w.includes('customField')));
    assert.deepEqual(await snapshot(f.root),before);
    const applied=JSON.parse((await success(f.run(['--json']))).stdout);assert.deepEqual(applied,{...plan,dryRun:false});
    const doc=await f.doc(target);assert.equal(doc.name,'demo');assert.equal(doc.description,'project description');assert.equal(doc.templates,'templates');
    assert.deepEqual(doc.properties,{external:'^2.0.0',license:'MIT',nested:{a:1},jest:'^30.0.0',packageManager:'pnpm',testRunner:'jest'});
    assert.deepEqual(doc.parents,['bundles/common','bundles/typescript','bundles/node-test','bundles/jest']);
    assert.equal(doc.scripts,undefined);
    const bundle=await f.doc('.laoban/bundles/typescript.yaml');
    assert.equal(bundle.scripts.compile.script.commandPartition,true);
    assert.equal(bundle.scripts.compile.script.linksOrder,true);
    assert.equal(bundle.scripts.compile.script.nativeLinksOrder,true);
    assert.equal(bundle.scripts.test.script[1].commandPartition,true);
    const after=await snapshot(f.root);
    assert.deepEqual(Object.fromEntries(Object.keys(before).map(k=>[k,after[k]])),before);
    const repeat=JSON.parse((await success(f.run(['--json']))).stdout);assert.ok(repeat.files.every(x=>x.action==='unchanged'));assert.deepEqual(await snapshot(f.root),after);
    const status=JSON.parse((await success(runCli(f.root,['admin','migration','status','--json']))).stdout);
    assert.equal(status.summary.errors,0);assert.equal(status.project.state,'both');assert.equal(status.templates.currentComplete,true);assert.equal(status.summary.templates.current,1);
    await success(runCli(f.root,['update']));
    const pkg=await f.doc('a/package.json');assert.equal(pkg.name,'a');assert.equal(pkg.version,'2.3.4');assert.equal(pkg.dependencies.external,'^2.0.0');assert.equal(pkg.private,true);
    for(const name of ['compile','test','check','publish']){
        const r=await success(runCli(f.root,[name,'--build','--dry-run']));
        assert.doesNotMatch(r.stdout,/echo old/);
    }
});
test('ordered legacy parent merge respects repeated ancestors in diamonds and deep object/array merge',async t=>{
    const f=await fixture(t,{parents:['parents/left.json','parents/right.json'],properties:{own:3,deep:{r:3},arr:['root']}});
    await f.put('parents/base.json',{properties:{winner:'base',deep:{b:1},arr:['base']}});
    await f.put('parents/left.json',{parents:['base.json'],properties:{winner:'left',deep:{l:2},arr:['left']}});
    await f.put('parents/right.json',{parents:['base.json'],properties:{right:true,arr:['right']}});
    await success(f.run(['--test-runner','node']));
    const d=await f.doc(target);
    assert.deepEqual(d.properties,{winner:'base',deep:{b:1,l:2,r:3},arr:['base','left','base','right','root'],right:true,own:3,packageManager:'pnpm',testRunner:'node'});
    assert.equal(d.templates,undefined);
});
test('selected custom scripts are translated, all others omitted; guard, scopes and actual script planning',async t=>{
    const f=await fixture(t,{name:'demo',templates:{node:'templates/node'},packageManager:'yarn',properties:{external:'1.0.0'},scripts:{
        custom:{description:'Custom checks',inLinksOrder:true,commands:[{command:'echo ${packageDetails.name} ${properties.external} ${packageManager}',guard:'${packageDetails.guards.test}',status:true},{command:'js:process.cwd()'},{command:'echo workspace',executionScope:'oncePerWorkSpace'}]},
        skip:{description:'Ignored',commands:['echo not selected']}
    }});
    await setupTemplates(f);
    const r=JSON.parse((await success(f.run(['--scripts','custom','--json']))).stdout);
    assert.deepEqual(r.migratedScripts,['custom']);assert.deepEqual(r.omittedScripts,['skip']);
    const d=await f.doc(target);
    assert.deepEqual(d.scripts.custom.script,[{command:'echo ${module.name} ${external} yarn',guard:'${module.test}',status:true,linksOrder:true},{command:'file:pwd',linksOrder:true},{command:'echo workspace',scope:'workspace',singleton:true,linksOrder:false}]);
    const planned=await success(runCli(f.root,['custom','--build','--dry-run','--full']));
    assert.match(planned.stdout,/echo a 1.0.0 yarn/);assert.match(planned.stdout,/echo workspace/);
});
test('bundled parents and canonical legacy version path resolve without network',async t=>{
    const f=await fixture(t,{parents:['@laoban@/laoban.json/core.laoban.json'],properties:{license:'Apache-2.0'}});
    await success(runCli(f.root,['admin','migration','templates']));
    const r=JSON.parse((await success(f.run(['--json']))).stdout);
    assert.deepEqual(r.templates,['javascript']);assert.ok(r.omittedScripts.includes('clean'));
    const d=await f.doc(target);assert.equal(d.properties.license,'Apache-2.0');assert.equal(d.templates,'templates');
});
test('preflight refuses missing work, unsupported requested scripts, invalid parent, and changed targets with zero writes',async t=>{
    for(const [label,setup,args,expected] of [
        ['missing templates',async f=>{await f.put('laoban.json',{templates:{node:'templates/node'}});await f.put('templates/node/.template.json',{files:{}});},[],/Convert legacy templates first/],
        ['missing modules',async f=>f.put('a/package.details.json',{name:'a',template:'node'}),[],/Convert all valid legacy module/],
        ['missing version',async f=>f.put('version.txt','1.0.0'),[],/Convert the legacy version/],
        ['missing parent',async f=>f.put('laoban.json',{parents:['missing.json']}),[],/Cannot resolve legacy configuration parents/],
        ['cycle',async f=>f.put('laoban.json',{parents:['laoban.json']}),[],/Cannot resolve legacy configuration parents/],
        ['outside parent',async f=>f.put('laoban.json',{parents:['../outside.json']}),[],/Cannot resolve legacy configuration parents/],
        ['unknown script',async()=>{},['--scripts','missing'],/Unknown legacy script/],
        ['standard script',async f=>f.put('laoban.json',{scripts:{compile:{description:'Old',commands:['echo old']}}}),['--scripts','compile'],/conflicts with a standard V2 command/],
        ['unsupported env',async f=>f.put('laoban.json',{scripts:{custom:{description:'Old',env:{SECRET:'s'},commands:['echo old']}}}),['--scripts','custom'],/env requires manual migration/],
        ['unsupported executor',async f=>f.put('laoban.json',{scripts:{custom:{description:'Old',commands:['js:doSomething()']}}}),['--scripts','custom'],/unsupported legacy executor/],
        ['duplicate selection',async()=>{},['--scripts','a,a'],/distinct legacy script names/],
        ['unsupported runner',async()=>{},['--test-runner','unknown'],/testRunner must be/],
        ['invalid version path',async f=>f.put('laoban.json',{versionFile:'other.txt'}),[],/Custom legacy versionFile/],
        ['existing root',async f=>f.put(target,{name:'edited'}),[],/Existing project migration target differs/],
        ['existing bundle',async f=>f.put('.laoban/bundles/jest.yaml',{extra:true}),[],/Existing project migration target differs/],
        ['existing reporter',async f=>f.put('.laoban/reporters/node-test-json.mjs','edited'),[],/Existing project migration target differs/],
    ])await t.test(label,async t=>{
        const f=await fixture(t,{});
        await setup(f);const before=await snapshot(f.root);
        for(const dry of [[],['--dry-run']]){
            const r=await f.run([...args,...dry]);assert.notEqual(r.status,0);assert.match(r.stderr,expected);assert.deepEqual(await snapshot(f.root),before);
        }
    });
});
test('changed legacy inputs, missing workflow resource and symlink targets prevent all writes',async t=>{
    const f=await fixture(t,{properties:{a:1}});
    const {localMigrationAccess}=require('@laoban/node-generation');
    const {inspectLocalPath,readLocalBinaryFile,readLocalDirectoryEntries}=require('@laoban/filesystem-local');
    const native=localMigrationAccess(f.root,inspectLocalPath,readLocalBinaryFile,readLocalDirectoryEntries);
    let count=0,writes=0;
    const r=await f.run([],{migrationAccess:()=>({observe:async(...args)=>{if(++count===1)await f.put('laoban.json',{properties:{a:2}});return native.observe(...args);},create:async(...args)=>{writes++;return native.create(...args);}})});
    assert.notEqual(r.status,0);assert.match(r.stderr,/Legacy configuration changed/);assert.equal(writes,0);await missing(f,'.laoban');
    const incomplete=await f.run([],{migrationWorkflowSource:async()=>value([])});
    assert.notEqual(incomplete.status,0);assert.match(incomplete.stderr,/Missing or duplicate standard V2 workflow/);await missing(f,'.laoban');
    const outside=await mkdtemp(join(tmpdir(),'laoban-project-outside-'));t.after(()=>rm(outside,{recursive:true,force:true}));
    await mkdir(join(f.root,'.laoban'));
    try{await symlink(outside,join(f.root,'.laoban/bundles'),'junction');}catch(e){if(['EPERM','EACCES','ENOSYS'].includes(e.code)){t.skip('links unavailable');return;}throw e;}
    const linked=await f.run();assert.notEqual(linked.status,0);assert.deepEqual(await readdir(outside),[]);await missing(f,target);
});
test('injected file formats are used for both parent reading and project YAML serialisation',async t=>{
    const f=await fixture(t,{parents:['parent.json']});await f.put('parent.json',{properties:{a:'b'}});
    const calls=[];
    const registry=new Map([...formats].map(([n,codec])=>[n,{parse:(path,bytes)=>{calls.push(['parse',n,path]);return codec.parse(path,bytes);},serialise:(doc,options)=>{calls.push(['serialise',n,Object.keys(doc)]);return codec.serialise(doc,options);}}]));
    await success(f.run([],{},registry));
    assert.ok(calls.some(c=>c[0]==='parse'&&c[1]==='json'&&c[2].endsWith('parent.json')));
    assert.ok(calls.some(c=>c[0]==='serialise'&&c[1]==='yaml'&&c[2].includes('parents')));
});
test('proposed configuration is loaded by the real V2 loader before any filesystem mutation',async t=>{
    for(const [name,edit,expected] of [
        ['unknown link',f=>f.put('a/module.laoban.yaml',{name:'a',template:'node',links:['missing']}),/Unknown dependency/],
        ['language conflict',f=>f.put('a/module.laoban.yaml',{name:'a',template:'node',language:'custom'}),/authored language conflicts/],
        ['duplicate name',f=>f.put('b/module.laoban.yaml',{name:'a',template:'node'}),/Invalid or incomplete module inventory/],
        ['missing template source',f=>rm(join(f.root,'.laoban/templates/node/package.json')),/Expected non-linked template file/],
    ])await t.test(name,async t=>{
        const f=await fixture(t,{name:'demo',templates:{node:'templates/node'},properties:{external:'1.0.0'}});
        await setupTemplates(f);await edit(f);
        const before=await snapshot(f.root);
        for(const args of [[],['--dry-run']]){
            const r=await f.run(args);assert.notEqual(r.status,0);assert.match(r.stderr,expected);assert.deepEqual(await snapshot(f.root),before);
        }
    });
});

test('existing templates2 catalogue can resume conversion without creating a second catalogue',async t=>{
    const f=await fixture(t,{name:'demo',templates:{node:'templates/node'},properties:{external:'1.0.0'}});
    await setupTemplates(f);
    await rename(join(f.root,'.laoban/templates'),join(f.root,'.laoban/templates2'));
    const before=await snapshot(f.root);
    const result=JSON.parse((await success(runCli(f.root,['admin','migration','templates','--json']))).stdout);
    assert.ok(result.files.every(file=>file.action==='unchanged'&&file.target.startsWith('.laoban/templates2/')));
    assert.deepEqual(await snapshot(f.root),before);
    await f.put('package.json',{name:'demo',private:true,workspaces:['a']});
    await success(f.run());
    assert.equal((await f.doc(target)).templates,'templates2');
    // A registered older catalogue still works if the standard folder exists.
    await f.put('.laoban/templates/unrelated/template.yaml',{language:'custom'});
    const registered=JSON.parse((await success(runCli(f.root,['admin','migration','templates','--json']))).stdout);
    assert.deepEqual(registered.files,result.files);
    const pm=JSON.parse((await success(runCli(f.root,['admin','migration','package-manager','--pnpm-version','11.25.0','--json']))).stdout);
    assert.equal(pm.rootTemplate,'.laoban/templates2/workspace');
    await success(runCli(f.root,['update']));
    assert.equal((await f.doc('a/package.json')).version,'2.3.4');
    await missing(f,'.laoban/templates/node');
    await missing(f,'.laoban/templates/workspace');
});
test('unregistered standard and previous catalogues are ambiguous and are not modified',async t=>{
    const f=await fixture(t,{name:'demo',templates:{node:'templates/node'},properties:{external:'1.0.0'}});
    await setupTemplates(f);
    await f.put('.laoban/templates2/node/template.yaml',{language:'custom'});
    const before=await snapshot(f.root);
    for(const stage of ['templates','project'])for(const args of [[],['--dry-run']]){
        const r=await runCli(f.root,['admin','migration',stage,...args]);
        assert.notEqual(r.status,0);
        assert.match(r.stderr,/Both \.laoban\/templates and \.laoban\/templates2 exist/);
        assert.deepEqual(await snapshot(f.root),before);
    }
});
