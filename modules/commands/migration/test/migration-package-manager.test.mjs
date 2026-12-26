import * as nodePaths from 'node:path';
const testPaths={...nodePaths,windowsIsAbsolute:nodePaths.win32.isAbsolute};
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,readdir,rm,symlink,access} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,dirname} from 'node:path';
import {createRequire} from 'node:module';
import {runCli} from '../test-support/cli-fixture.mjs';
const require=createRequire(import.meta.url);
const {decodeDocument,standardFileFormats}=require('@laoban/config-discovery');
const {valueOrThrow}=require('@laoban/errors');
const {nativeCommandServices}=require('../test-support/commands.cjs');
const formats=standardFileFormats(require('@laoban/yaml-format').yamlFileFormat),version='11.25.0';
const pin=['--pnpm-version',version];
const defaultBuildPermissions={'@parcel/watcher':true,esbuild:true};
async function fixture(t,manifest={name:'example',private:true,packageManager:'yarn@4.19.0'}){
    const root=await mkdtemp(join(tmpdir(),'laoban-pm-migration-'));
    t.after(()=>rm(root,{recursive:true,force:true}));
    const put=async(path,data)=>{const dest=join(root,path);await mkdir(dirname(dest),{recursive:true});await writeFile(dest,typeof data==='string'?data:JSON.stringify(data));};
    const read=path=>readFile(join(root,path));
    const doc=async path=>valueOrThrow(decodeDocument(testPaths,path,await read(path),formats));
    const run=(args=[],overrides={})=>runCli(root,['admin','migration','package-manager',...args],overrides);
    await put('laoban.json',{});
    await put('.laoban/laoban.yaml','name: example\n');
    if(manifest!==null)await put('package.json',manifest);
    return {root,put,read,doc,run};
}
const success=async promise=>{const r=await promise;assert.equal(r.status,0,r.stderr);return r;};
const failure=async(promise,pattern)=>{const r=await promise;assert.notEqual(r.status,0);assert.match(r.stderr,pattern);return r;};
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
test('migrate COBOL-like manifest, preserve unrelated metadata and legacy files, dry-run/JSON/tee and protected registered root template',async t=>{
    const manifest={name:'demo',private:true,packageManager:'yarn@4.19.0',workspaces:['modules/**','!modules/examples/**'],resolutions:{
        '@types/node@npm:*':'22.20.7','cross-spawn@npm:^7.0.0':'7.1.1','cross-spawn@npm:^7.0.3':'7.1.1','@scope/pkg':'^2.0.0'},
        scripts:{architecture:'yarn workspace @scope/a test',laoban:'laoban',local:'node ./index.js'},devDependencies:{typescript:'6.0.3',alias:'npm:typescript@5.9.3'},custom:{setting:true}};
    const f=await fixture(t,manifest);
    await f.put('modules/a/module.laoban.yaml','name: "@scope/a"\nlanguage: typescript\n');
    await f.put('modules/a/package.json',{name:'@scope/a',dependencies:{external:'^2'}});
    await f.put('yarn.lock','original lock');await f.put('.yarnrc.yml','npmAuthToken: SECRET_SENTINEL\n');
    await f.put('.npmrc','//registry.npmjs.org/:_authToken=SECRET_SENTINEL');
    const before=await snapshot(f.root);
    let copied;
    const preview=await success(f.run([...pin,'--dry-run','--json','--clip','-d',join(f.root,'modules/a')],{copyToClipboard:async s=>{copied=s;}}));
    assert.equal(copied,preview.stdout);assert.doesNotMatch(preview.stdout,/SECRET_SENTINEL/);
    assert.deepEqual(await snapshot(f.root),before);
    const plan=JSON.parse(preview.stdout);
    assert.equal(plan.packageManager,'pnpm@'+version);assert.deepEqual(plan.packages,manifest.workspaces);assert.equal(plan.moduleCount,1);
    assert.deepEqual(plan.reviewScripts,['architecture','laoban']);
    assert.equal(plan.rootTemplate,'.laoban/templates/workspace');
    assert.deepEqual(plan.buildPermissionsAdded,Object.keys(defaultBuildPermissions));
    assert.deepEqual(plan.files,[{target:'pnpm-workspace.yaml',action:'create'},{target:'package.json',action:'update'},
        ...['package.json','pnpm-workspace.yaml','template.yaml'].map(name=>({target:plan.rootTemplate+'/'+name,action:'create'})),
        {target:'.laoban/laoban.yaml',action:'update'}]);
    const full=await success(f.run([...pin,'--dryRun','--full','--clip'],{copyToClipboard:async s=>{copied=s;}}));
    assert.equal(copied,full.stdout);assert.match(full.stdout,/package modules\/\*\*/);assert.match(full.stdout,/override @types\/node@\*/);
    assert.match(full.stdout,/Root template: \.laoban\/templates\/workspace/);
    assert.match(full.stdout,/allow @parcel\/watcher \(migration default\)/);
    assert.match(full.stdout,/allow esbuild \(migration default\)/);
    assert.ok(plan.warnings.some(w=>w.includes('yarn.lock')));assert.ok(plan.warnings.some(w=>w.includes('.yarnrc.yml')));
    const applied=JSON.parse((await success(f.run([...pin,'--json']))).stdout);
    assert.deepEqual(applied,{...plan,dryRun:false});
    const {workspaces,resolutions,packageManager,...other}=manifest;
    assert.deepEqual(await f.doc('package.json'),{...other,packageManager:'pnpm@'+version});
    assert.deepEqual(await f.doc('pnpm-workspace.yaml'),{packages:workspaces,allowBuilds:defaultBuildPermissions,overrides:{'@types/node@*':'22.20.7','cross-spawn@^7.0.0':'7.1.1','cross-spawn@^7.0.3':'7.1.1','@scope/pkg':'^2.0.0'}});
    const after=await snapshot(f.root);
    for(const p of Object.keys(before).filter(p=>!['package.json','.laoban/laoban.yaml'].includes(p)))assert.equal(after[p],before[p],p);
    assert.deepEqual(await f.doc('.laoban/laoban.yaml'),{name:'example',templates:'templates',template:'workspace'});
    assert.deepEqual(await f.doc(plan.rootTemplate+'/package.json'),await f.doc('package.json'));
    assert.deepEqual(await f.doc(plan.rootTemplate+'/pnpm-workspace.yaml'),await f.doc('pnpm-workspace.yaml'));
    const update=JSON.parse((await success(runCli(f.root,['update','--dry-run','--json']))).stdout);
    assert.deepEqual(update.modules.find(m=>m.directory==='.').files.map(f=>[f.target,f.action]),[['package.json','unchanged'],['pnpm-workspace.yaml','unchanged']]);
    await failure(f.run(['--json']),/Root template already registered/);
    assert.deepEqual(await snapshot(f.root),after);
});
test('fallback to exact module dirs, excluding nested projects; preserve existing pnpm pin',async t=>{
    const f=await fixture(t,{name:'demo',packageManager:'pnpm@'+version,private:true});
    await f.put('modules/deep/a/module.laoban.yaml','name: a\nlanguage: typescript\n');
    await f.put('modules/b/module.laoban.yaml','name: b\nlanguage: typescript\n');
    await f.put('nested/.laoban/laoban.yaml','name: nested\n');
    await f.put('nested/a/module.laoban.yaml','name: nested-a\n');
    await success(f.run());assert.deepEqual(await f.doc('pnpm-workspace.yaml'),{packages:['modules/b','modules/deep/a'],allowBuilds:defaultBuildPermissions});
});
test('Yarn object workspace and existing pnpm configuration merge without losing unrelated settings',async t=>{
    const f=await fixture(t,{name:'demo',packageManager:'yarn',workspaces:{packages:['modules/*']},resolutions:{'foo@npm:^1':'2'},pnpm:{overrides:{bar:'3'},onlyBuiltDependencies:['abc']}});
    await f.put('pnpm-workspace.yaml','packages: [modules/*]\ntag: next\noverrides:\n  foo@^1: "2"\n  baz: "4"\n');
    await f.put('pnpm-lock.yaml','lockfileVersion: 9.0\n');
    const r=JSON.parse((await success(f.run([...pin,'--json']))).stdout);
    assert.deepEqual(r.files.map(p=>p.action),['update','update','create','create','create','update']);
    assert.deepEqual(await f.doc('pnpm-workspace.yaml'),{packages:['modules/*'],tag:'next',overrides:{'foo@^1':'2',bar:'3',baz:'4'}});
    assert.deepEqual((await f.doc('package.json')).pnpm,{onlyBuiltDependencies:['abc']});
    assert.equal((await f.read('pnpm-lock.yaml')).toString(),'lockfileVersion: 9.0\n');
    const before=await snapshot(f.root);await failure(f.run(),/Root template already registered/);assert.deepEqual(await snapshot(f.root),before);
});
test('preflight rejects every ambiguous or unsupported case without changes',async t=>{
    const cases=[
        ['missing manifest',null,undefined,/Expected ordinary file: package.json/],
        ['invalid manifest','[]',undefined,/expected an object/],
        ['missing pin',{name:'demo',packageManager:'yarn'},undefined,/specify --pnpm-version/,[]],
        ['floating pin',{name:'demo'},undefined,/exact version/,['--pnpm-version','latest']],
        ['different pin',{name:'demo',packageManager:'pnpm@10.0.0'},undefined,/Existing pnpm version differs/],
        ['manager',{name:'demo',packageManager:'bun@1.0.0'},undefined,/Unsupported existing package manager/],
        ['nohoist',{workspaces:{packages:['modules/*'],nohoist:['*']}},undefined,/Unsupported Yarn workspaces/],
        ['unsafe glob',{workspaces:['../outside/*']},undefined,/portable relative/],
        ['different patterns',{workspaces:['modules/*']},'packages: [other/*]\n',/workspace packages differ/],
        ['resolution ancestry',{resolutions:{'parent/child':'2'}},undefined,/Unsupported Yarn resolution selector/],
        ['override conflict',{resolutions:{'foo@npm:^1':'2'}},'overrides: {"foo@^1": "3"}\n',/Conflicting dependency override/],
        ['normalised duplicate',{resolutions:{'foo@npm:^1':'2','foo@^1':'3'}},undefined,/Conflicting dependency override/],
        ['invalid overrides',{resolutions:{foo:1}},undefined,/non-empty override/],
        ['bad workspace',{name:'demo'},'[]',/expected an object/],
        ['unsafe keys','{"__proto__":{"x":1}}',undefined,/Unsafe document keys/]
    ];
    for(const [name,manifest,workspace,pattern,args=pin] of cases)await t.test(name,async t=>{
        const f=await fixture(t,manifest);if(workspace!==undefined)await f.put('pnpm-workspace.yaml',workspace);
        const before=await snapshot(f.root);await failure(f.run(args,{discoverPnpmVersion:async()=>undefined}),pattern);assert.deepEqual(await snapshot(f.root),before);
    });
});
test('requires converted project and all module descriptors; dry-run neither creates nor replaces',async t=>{
    const f=await fixture(t);
    await rm(join(f.root,'.laoban'),{recursive:true});
    await failure(f.run([...pin,'--dry-run']),/Convert the project configuration/);
    await f.put('.laoban/laoban.yaml','name: example\n');
    await f.put('a/package.details.json',{name:'a',template:'node'});
    const before=await snapshot(f.root);await failure(f.run(pin),/Convert all valid module descriptors/);assert.deepEqual(await snapshot(f.root),before);
});
test('changed root metadata is detected before any writes',async t=>{
    const f=await fixture(t);
    const native=nativeCommandServices(()=>{},()=>{}).packageManagerMigrationAccess(f.root);
    let observations=0,writes=0;
    await failure(f.run(pin,{packageManagerMigrationAccess:()=>({
        observe:async path=>{if(++observations===3)await f.put('package.json',{name:'concurrent change'});return native.observe(path);},
        write:async(...args)=>{writes++;return native.write(...args);}
    })}),/target changed/);
    assert.equal(writes,0);assert.equal((await f.doc('package.json')).name,'concurrent change');
    await assert.rejects(access(join(f.root,'pnpm-workspace.yaml')));
});
test('nonordinary and aliased metadata targets cannot be replaced',async t=>{
    for(const target of ['directory','alias','symlink'])await t.test(target,async t=>{
        const f=await fixture(t);
        if(target==='directory')await mkdir(join(f.root,'pnpm-workspace.yaml'));
        if(target==='alias')await f.put('PNPM-WORKSPACE.YAML','packages: []\n');
        if(target==='symlink'){
            await f.put('outside.yaml','packages: []\n');
            try{await symlink(join(f.root,'outside.yaml'),join(f.root,'pnpm-workspace.yaml'),'file');}catch(e){if(e.code==='EPERM'||e.code==='EACCES'){t.skip('symlink permission unavailable');return;}throw e;}
        }
        const before=await snapshot(f.root);await failure(f.run(pin),/ordinary|Ambiguous/);assert.deepEqual(await snapshot(f.root),before);
    });
});
test('new package manager port cannot write arbitrary root files',async t=>{
    const f=await fixture(t);const native=nativeCommandServices(()=>{},()=>{}).packageManagerMigrationAccess(f.root);
    assert.throws(()=>native.write('laoban.json',new Uint8Array(),{kind:'missing'}),/Not a package manager metadata path/);
    assert.throws(()=>native.write('.laoban/elsewhere/workspace/other.json',new Uint8Array(),{kind:'missing'}),/Not a package manager metadata path/);
    assert.throws(()=>native.write('.laoban/templates/workspace/package.json',new Uint8Array(),{kind:'file',bytes:new Uint8Array()}),/create-only/);
});
test('filesystem status reflects package manager files, including reverted or deleted workspace metadata',async t=>{
    const f=await fixture(t);await f.put('yarn.lock','old lock');
    const status=async()=>JSON.parse((await success(runCli(f.root,['admin','migration','status','--json']))).stdout).packageManager;
    assert.deepEqual(await status(),{declared:'yarn@4.19.0',manifest:'valid',workspace:'missing',lockfiles:['yarn.lock'],rootFiles:{manifest:'unmanaged',workspace:'unmanaged'}});
    await success(f.run(pin));assert.deepEqual(await status(),{declared:'pnpm@'+version,manifest:'valid',workspace:'valid',lockfiles:['yarn.lock'],rootTemplate:'workspace',rootFiles:{manifest:'managed',workspace:'managed'}});
    await rm(join(f.root,'pnpm-workspace.yaml'));assert.equal((await status()).workspace,'missing');
    await rm(join(f.root,'package.json'));assert.deepEqual((await status()).rootFiles,{manifest:'managed',workspace:'managed'});
});
test('retry after an interrupted write reuses the created workspace safely',async t=>{
    const f=await fixture(t,{name:'demo',packageManager:'yarn',workspaces:['modules/*'],resolutions:{foo:'2'}});
    const native=nativeCommandServices(()=>{},()=>{}).packageManagerMigrationAccess(f.root);
    await failure(f.run(pin,{packageManagerMigrationAccess:()=>({...native,write:async(path,...args)=>{
        if(path==='package.json')throw Error('simulated I/O failure');
        return native.write(path,...args);
    }})}),/simulated I\/O failure/);
    assert.equal((await f.doc('package.json')).packageManager,'yarn');
    const r=JSON.parse((await success(f.run([...pin,'--json']))).stdout);
    assert.deepEqual(r.files.map(p=>p.action),['unchanged','update','create','create','create','update']);
});
test('versioned workspace uses the configured catalogue and release variables, preserves literal shell expressions and regenerates both targets',async t=>{
    const manifest={name:'root-name',private:true,version:'0.0.0',packageManager:'yarn@4.0.0',scripts:{literal:'echo ${HOME}'},dependencies:{xlsx:'https://example.org/xlsx.tgz'},custom:{list:[null,1],value:null}};
    const f=await fixture(t,manifest);
    await f.put('.laoban/laoban.yaml',{name:'different-project-name',templates:'custom/catalogue',properties:{keep:true}});
    await f.put('.laoban/templates/unused/template.yaml',{language:'typescript'});
    await f.put('.laoban/version.yaml',{version:'2.3.4',alpha:0,beta:0,rc:0});
    await f.put('pnpm-workspace.yaml',{packages:['modules/*'],tag:'old-tag',overrides:{foo:'2'}});
    await f.put('.laoban/custom/catalogue/node/template.yaml',{language:'typescript'});
    const before=await snapshot(f.root);
    const dry=JSON.parse((await success(f.run([...pin,'--dry-run','--json']))).stdout);
    assert.equal(dry.rootTemplate,'.laoban/custom/catalogue/workspace');
    assert.deepEqual(await snapshot(f.root),before);
    await success(f.run(pin));
    const base=dry.rootTemplate;
    assert.deepEqual(await f.doc(base+'/template.yaml'),{language:'workspace',files:[
        {file:'package.json',parse:'json',inject:[{from:'version',to:'version'}]},
        {file:'pnpm-workspace.yaml',parse:'yaml',inject:[{from:'releaseTag',to:'tag'}]}
    ]});
    assert.equal((await f.doc(base+'/package.json')).version,undefined);
    assert.equal((await f.doc(base+'/pnpm-workspace.yaml')).tag,undefined);
    assert.deepEqual(await f.doc('package.json'),{...manifest,packageManager:'pnpm@'+version,version:'2.3.4'});
    assert.deepEqual(await f.doc('pnpm-workspace.yaml'),{packages:['modules/*'],tag:'latest',overrides:{foo:'2'},allowBuilds:defaultBuildPermissions});
    assert.deepEqual(await f.doc('.laoban/laoban.yaml'),{name:'different-project-name',templates:'custom/catalogue',properties:{keep:true},template:'workspace'});
    const pkg=await f.read('package.json'),ws=await f.read('pnpm-workspace.yaml');
    await rm(join(f.root,'package.json'));await rm(join(f.root,'pnpm-workspace.yaml'));
    await success(runCli(f.root,['update']));
    assert.deepEqual(await f.read('package.json'),pkg);assert.deepEqual(await f.read('pnpm-workspace.yaml'),ws);
    await success(runCli(f.root,['update','--alpha']));
    assert.equal((await f.doc('package.json')).version,'2.4.0-alpha.1');
    assert.equal((await f.doc('pnpm-workspace.yaml')).tag,'next');
    assert.equal((await f.doc('package.json')).scripts.literal,manifest.scripts.literal);
    assert.deepEqual((await f.doc('package.json')).dependencies,manifest.dependencies);
    const report=await status(f);assert.deepEqual(report.packageManager.rootFiles,{manifest:'managed',workspace:'managed'});
    assert.match((await success(runCli(f.root,['admin','migration','status']))).stdout,/Root files: package.json managed; pnpm-workspace.yaml managed/);
});

test('root module, custom registered template, and preexisting workspace source are protected before any writes',async t=>{
    for(const scenario of ['root module','registered','existing source','linked source'])await t.test(scenario,async t=>{
        const f=await fixture(t);
        if(scenario==='root module')await f.put('module.laoban.yaml',{name:'root',language:'typescript'});
        else if(scenario==='registered'){
            await f.put('.laoban/laoban.yaml',{name:'example',templates:'templates2',template:'other'});
            await f.put('.laoban/templates2/other/template.yaml',{language:'workspace'});
        }else{
            await f.put('.laoban/laoban.yaml',{name:'example',templates:'templates2'});
            if(scenario==='existing source')await f.put('.laoban/templates2/workspace/package.json',{custom:'do not overwrite'});
            else{
                await f.put('outside.json',{custom:'do not overwrite'});
                await mkdir(join(f.root,'.laoban/templates2/workspace'),{recursive:true});
                try{await symlink(join(f.root,'outside.json'),join(f.root,'.laoban/templates2/workspace/package.json'),'file');}
                catch(e){if(e.code==='EPERM'||e.code==='EACCES'){t.skip('symlink permission unavailable');return;}throw e;}
            }
        }
        const before=await snapshot(f.root);
        await failure(f.run(pin),/root template|workspace template|Nonordinary|Invalid V2 workspace/i);
        assert.deepEqual(await snapshot(f.root),before);
    });
});

test('actual pnpm installs generated workspace links offline without external dependencies',async t=>{
    const {spawnSync}=await import('node:child_process');
    const runner=(command,cwd)=>spawnSync(command,{shell:true,cwd,encoding:'utf8',timeout:60000});
    const detected=runner('pnpm --version',process.cwd());
    assert.equal(detected.status,0,detected.stderr);
    const actualVersion=detected.stdout.trim().split(/\r?\n/).at(-1);
    assert.match(actualVersion,/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/);
    const f=await fixture(t,{name:'demo',private:true,packageManager:'yarn@4.0.0',workspaces:['modules/**']});
    await rm(join(f.root,'.laoban'),{recursive:true});
    await f.put('laoban.json',{name:'example',templates:{node:'templates/node'}});
    await f.put('templates/node/.template.json',{files:{'package.json':{templated:'${}',postProcess:'packageJson()'}}});
    await f.put('templates/node/package.json',{name:'${packageDetails.name}',version:'${version}'});
    await f.put('modules/a/package.details.json',{name:'@demo/a',template:'node',links:['@demo/b']});
    await f.put('modules/nested/b/package.details.json',{name:'@demo/b',template:'node'});
    await f.put('version.txt','1.0.0');
    for(const command of ['convert','templates','project'])await success(runCli(f.root,['admin','migration',command]));
    await success(f.run(['--pnpm-version',actualVersion]));
    await success(runCli(f.root,['update']));
    assert.equal((await f.doc('modules/a/package.json')).dependencies['@demo/b'],'workspace:*');
    const install=runner('pnpm install --offline --ignore-scripts --no-frozen-lockfile',f.root);
    assert.equal(install.status,0,install.stderr+'\n'+install.stdout);
    assert.equal((await f.doc('modules/a/node_modules/@demo/b/package.json')).name,'@demo/b');
    assert.ok((await f.read('pnpm-lock.yaml')).length);
});

const compatibilityCode='package-manager-incompatibility';
const findings=r=>r.diagnostics.filter(d=>d.code===compatibilityCode);
const status=async f=>JSON.parse((await success(runCli(f.root,['admin','migration','status','--json']))).stdout);

test('early status finds legacy literal dependencies, retains normal dependencies and redacts authenticated sources',async t=>{
    const f=await fixture(t);
    await rm(join(f.root,'.laoban'),{recursive:true});
    await f.put('laoban.json',{});
    await f.put('a/package.details.json',{name:'a',template:'node',packageJson:{
        dependencies:{xlsx:'https://cdn.sheetjs.com/xlsx-0.20.3/xlsx-0.20.3.tgz',normal:'^1',alias:'npm:normal@^1'},
        devDependencies:{git:'git+https://user:SECRET_SENTINEL@example.com/a.git?token=SECRET_SENTINEL#ref'},
        optionalDependencies:{local:'file:../x'},peerDependencies:{framework:'workspace:*'}}});
    const before=await snapshot(f.root);
    const report=await status(f);
    const found=findings(report);
    assert.equal(found.length,3);assert.ok(found.every(d=>d.severity==='warning'&&d.module==='a'&&d.path==='a/package.details.json'));
    assert.equal(found.find(d=>d.dependency==='xlsx').source,'https://cdn.sheetjs.com/xlsx-0.20.3/xlsx-0.20.3.tgz');
    assert.equal(found.find(d=>d.dependency==='git').source,'git+https://example.com/a.git');
    assert.doesNotMatch(JSON.stringify(report),/SECRET_SENTINEL/);
    assert.deepEqual(await snapshot(f.root),before);
});

test('status and package-manager share findings from real generated manifests, not stale package.json; warnings do not block migration',async t=>{
    const f=await fixture(t,{name:'demo',private:true,packageManager:'yarn@4.0.0',workspaces:['modules/**'],
        dependencies:{rootChoice:'https://example.org/direct.tgz'}});
    await rm(join(f.root,'.laoban'),{recursive:true});
    await f.put('laoban.json',{name:'example',properties:{download:'https://example.org/from-property.tgz'},templates:{base:'templates/base',node:'templates/node'}});
    await f.put('templates/base/.template.json',{files:{'package.json':{templated:'${}',postProcess:'packageJson()'}}});
    await f.put('templates/base/package.json',{name:'${packageDetails.name}',version:'${version}',dependencies:{fromProperty:'${properties.download}',overridden:'https://example.org/old.tgz',normal:'^1'}});
    await f.put('templates/node/.template.json',{parent:'../base',files:{}});
    await f.put('modules/a/package.details.json',{name:'a',template:'node',links:['b'],packageJson:{dependencies:{overridden:'^2',xlsx:'https://cdn.sheetjs.com/xlsx-0.20.3/xlsx-0.20.3.tgz'}}});
    await f.put('modules/b/package.details.json',{name:'b',template:'base',packageJson:{dependencies:{fromProperty:'^3',overridden:'^2'}}});
    await f.put('modules/a/package.json',{name:'a',dependencies:{stale:'https://example.org/stale.tgz'}});
    await f.put('version.txt','1.0.0');
    for(const command of ['convert','templates','project'])await success(runCli(f.root,['admin','migration',command]));
    const before=await snapshot(f.root);
    const s=await status(f);
    const found=findings(s);
    assert.deepEqual(found.map(d=>d.dependency),['fromProperty','xlsx']);
    assert.ok(found.every(d=>d.path==='modules/a/package.json'&&d.module==='modules/a'));
    assert.ok(found.every(d=>d.severity==='warning'));
    const summary=await success(runCli(f.root,['admin','migration','status']));
    assert.match(summary.stdout,/Package manager compatibility: 2 warning\(s\)/);
    assert.doesNotMatch(summary.stdout,/from-property\.tgz/);
    const full=await success(runCli(f.root,['admin','migration','status','--full']));
    assert.match(full.stdout,/\[package-manager-incompatibility\] modules\/a\/package.json: dependencies\.xlsx/);
    const preview=JSON.parse((await success(f.run([...pin,'--dry-run','--json']))).stdout);
    assert.deepEqual(preview.exoticSubdepsAllowed,found);
    assert.deepEqual(findings(preview),[]);
    assert.deepEqual(await snapshot(f.root),before);
    const real=await success(f.run(pin));
    assert.match(real.stdout,/Exotic dependency compatibility: blockExoticSubdeps: false/);
    assert.match(real.stdout,/Package manager compatibility: 0 warning\(s\)/);
    assert.match(real.stdout,/dependencies\.xlsx/);
    assert.equal((await f.doc('package.json')).packageManager,'pnpm@'+version);
    assert.deepEqual(await f.read('modules/a/package.json'),Buffer.from(before['modules/a/package.json'],'base64'));
    assert.deepEqual(findings(await status(f)),[]);
    const workspaceSource=preview.rootTemplate+'/pnpm-workspace.yaml';
    assert.equal((await f.doc(workspaceSource)).blockExoticSubdeps,false);
    const sourceText=(await f.read(workspaceSource)).toString();
    assert.match(sourceText,/# Module: modules\/a/);
    assert.match(sourceText,/# Dependency: dependencies.fromProperty/);
    assert.match(sourceText,/# Source: https:\/\/cdn.sheetjs.com\/xlsx-0.20.3\/xlsx-0.20.3.tgz/);
    assert.doesNotMatch(sourceText,/stale\.tgz|old\.tgz|direct\.tgz/);
    const generated=await f.read('pnpm-workspace.yaml');
    await rm(join(f.root,'pnpm-workspace.yaml'));
    await success(runCli(f.root,['update']));
    assert.deepEqual(await f.read('pnpm-workspace.yaml'),generated);
    assert.equal((await f.doc('pnpm-workspace.yaml')).tag,'latest');
    assert.match(generated.toString(),/# Dependency: dependencies.xlsx/);
    await success(runCli(f.root,['update','--alpha']));
    assert.equal((await f.doc('pnpm-workspace.yaml')).tag,'next');
    assert.match((await f.read('pnpm-workspace.yaml')).toString(),/# Dependency: dependencies.xlsx/);
    const changed=await snapshot(f.root);
    assert.deepEqual(findings(await status(f)),[]);
    assert.deepEqual(await snapshot(f.root),changed);
});

test('a generation failure reports incomplete preview but does not hide other module findings or stop package migration',async t=>{
    const f=await fixture(t);
    await f.put('.laoban/laoban.yaml','name: example\ntemplates: templates\n');
    await f.put('.laoban/templates/broken/template.yaml','language: typescript\nfiles:\n  - file: package.json\n    parse: json\n    template: dollarsBrace\n');
    await f.put('.laoban/templates/broken/package.json','{"name":"${unknownVariable}"}');
    await f.put('a/module.laoban.yaml','name: a\ntemplate: broken\nlanguage: typescript\n');
    await f.put('a/package.json',{name:'a',dependencies:{external:'https://example.org/fallback.tgz'}});
    await f.put('b/module.laoban.yaml','name: b\nlanguage: typescript\n');
    await f.put('b/package.json',{name:'b',optionalDependencies:{other:'github:org/repo'}});
    const s=await status(f);
    assert.ok(s.diagnostics.some(d=>d.code==='package-manager-compatibility-unavailable'&&d.path==='a/package.json'));
    assert.deepEqual(findings(s).map(d=>d.dependency),['external','other']);
    const preview=JSON.parse((await success(f.run([...pin,'--dry-run','--json']))).stdout);
    assert.deepEqual(preview.exoticSubdepsAllowed,findings(s));
    assert.deepEqual(findings(preview),[]);
    assert.ok(preview.diagnostics.some(d=>d.code==='package-manager-compatibility-unavailable'));
});

test('create-if-missing package manifests are checked as preserved by the real update planner',async t=>{
    const f=await fixture(t);
    await f.put('.laoban/laoban.yaml','name: example\ntemplates: templates\n');
    await f.put('.laoban/templates/node/template.yaml','language: typescript\nfiles:\n  - file: package.json\n    parse: json\n    ownership: create-if-missing\n');
    await f.put('.laoban/templates/node/package.json',{name:'a',dependencies:{templateOnly:'https://example.org/template.tgz'}});
    await f.put('a/module.laoban.yaml','name: a\ntemplate: node\nlanguage: typescript\n');
    await f.put('a/package.json',{name:'a',dependencies:{retained:'github:org/repo'}});
    const before=await snapshot(f.root);
    assert.deepEqual(findings(await status(f)).map(d=>d.dependency),['retained']);
    assert.deepEqual(await snapshot(f.root),before);
    await rm(join(f.root,'a/package.json'));
    assert.deepEqual(findings(await status(f)).map(d=>d.dependency),['templateOnly']);
    await assert.rejects(access(join(f.root,'a/package.json')));
});


test('unmanaged and early legacy projects respect only an explicit boolean false in workspace settings',async t=>{
    const f=await fixture(t);
    await f.put('a/module.laoban.yaml',{name:'a',language:'typescript'});
    await f.put('a/package.json',{name:'a',dependencies:{xlsx:'https://example.org/xlsx.tgz',git:'github:org/repo',local:'file:../x',other:'custom:abc'}});
    for(const [setting,expected] of [
        [undefined,['git','local','other','xlsx']],
        [true,['git','local','other','xlsx']],
        ['false',['git','local','other','xlsx']],
        [false,['local','other']]
    ]){
        await f.put('pnpm-workspace.yaml',{packages:['a'],...(setting===undefined?{}:{blockExoticSubdeps:setting})});
        const before=await snapshot(f.root);
        assert.deepEqual(findings(await status(f)).map(d=>d.dependency),expected);
        assert.deepEqual(await snapshot(f.root),before);
    }
    // The same diagnostics are used by package-manager migration.
    const preview=JSON.parse((await success(f.run([...pin,'--dry-run','--json']))).stdout);
    assert.deepEqual(findings(preview).map(d=>d.dependency),['local','other']);
    const applied=JSON.parse((await success(f.run([...pin,'--json']))).stdout);
    assert.deepEqual(findings(applied),findings(preview));
    assert.equal((await f.doc('pnpm-workspace.yaml')).blockExoticSubdeps,false);
    assert.deepEqual(findings(await status(f)),findings(preview));
    await rm(join(f.root,'.laoban'),{recursive:true});
    await rm(join(f.root,'a/module.laoban.yaml'));
    await f.put('a/package.details.json',{name:'a',template:'node',packageJson:{dependencies:{xlsx:'https://example.org/xlsx.tgz'}}});
    assert.deepEqual(findings(await status(f)).map(d=>d.dependency),['local','other']);
});

test('managed workspace policy follows the effective template before update, not stale generated YAML',async t=>{
    const f=await fixture(t);
    await f.put('a/module.laoban.yaml',{name:'a',language:'typescript'});
    await f.put('a/package.json',{name:'a',dependencies:{xlsx:'https://example.org/xlsx.tgz',git:'github:org/repo'}});
    await f.put('pnpm-workspace.yaml',{packages:['a'],blockExoticSubdeps:true});
    await success(f.run(pin));
    const source='.laoban/templates/workspace/pnpm-workspace.yaml';
    const {blockExoticSubdeps:_,...initial}=await f.doc(source);
    const check=async expected=>{
        const before=await snapshot(f.root);
        const json=await status(f);
        assert.deepEqual(findings(json).map(d=>d.dependency),expected);
        const focused=await success(runCli(f.root,['admin','migration','status','--diagnostics']));
        const summary=await success(runCli(f.root,['admin','migration','status']));
        const full=await success(runCli(f.root,['admin','migration','status','--full']));
        if(expected.length){
            for(const r of [focused,full])assert.match(r.stdout,/dependencies\.xlsx/);
            assert.match(focused.stdout,/set blockExoticSubdeps: false in pnpm-workspace.yaml/);
            assert.match(summary.stdout,/Package manager compatibility: 2 warning/);
        }else{
            for(const r of [focused,full])assert.doesNotMatch(r.stdout,/\[package-manager-incompatibility\]/);
            assert.doesNotMatch(summary.stdout,/Package manager compatibility: [1-9]/);
        }
        assert.deepEqual(await snapshot(f.root),before);
    };
    await check(['git','xlsx']);
    await f.put(source,{...initial,blockExoticSubdeps:false});
    assert.equal((await f.doc('pnpm-workspace.yaml')).blockExoticSubdeps,true);
    await check([]);
    await success(runCli(f.root,['update']));
    assert.equal((await f.doc('pnpm-workspace.yaml')).blockExoticSubdeps,false);
    await f.put(source,{...initial,blockExoticSubdeps:true});
    await check(['git','xlsx']);
    await f.put(source,initial);await check(['git','xlsx']);
    await f.put(source,{...initial,blockExoticSubdeps:'false'});await check(['git','xlsx']);
    await f.put(source,{...initial,blockExoticSubdeps:false});
    await rm(join(f.root,'pnpm-workspace.yaml'));
    await check([]);
});

test('preserved workspace files use actual settings; failed root previews never hide exotic dependency warnings',async t=>{
    const f=await fixture(t);
    await f.put('a/module.laoban.yaml',{name:'a',language:'typescript'});
    await f.put('a/package.json',{name:'a',dependencies:{xlsx:'https://example.org/xlsx.tgz'}});
    await f.put('.laoban/laoban.yaml',{name:'example',templates:'templates',template:'workspace'});
    const base='.laoban/templates/workspace/';
    await f.put(base+'template.yaml',{language:'workspace',files:[{file:'pnpm-workspace.yaml',parse:'yaml',ownership:'create-if-missing'}]});
    await f.put(base+'pnpm-workspace.yaml',{packages:['a'],blockExoticSubdeps:false});
    await f.put('pnpm-workspace.yaml',{packages:['a'],blockExoticSubdeps:true});
    assert.deepEqual(findings(await status(f)).map(d=>d.dependency),['xlsx']);
    await f.put(base+'pnpm-workspace.yaml',{packages:['a'],blockExoticSubdeps:true});
    await f.put('pnpm-workspace.yaml',{packages:['a'],blockExoticSubdeps:false});
    assert.deepEqual(findings(await status(f)),[]);
    await f.put(base+'template.yaml',{language:'workspace',files:[{file:'pnpm-workspace.yaml',parse:'yaml',template:'dollarsBrace'}]});
    await f.put(base+'pnpm-workspace.yaml','packages: [a]\nblockExoticSubdeps: ${unknownVariable}\n');
    const before=await snapshot(f.root),report=await status(f);
    assert.deepEqual(findings(report).map(d=>d.dependency),['xlsx']);
    assert.ok(report.diagnostics.some(d=>d.code==='package-manager-compatibility-unavailable'&&d.path==='pnpm-workspace.yaml'));
    assert.deepEqual(await snapshot(f.root),before);
    // If the workspace cannot be loaded, a stale permissive root does not count.
    await f.put('.laoban/laoban.yaml',{name:'example',templates:'missing',template:'workspace'});
    assert.deepEqual(findings(await status(f)).map(d=>d.dependency),['xlsx']);
});


test('build permissions merge conservatively and report only new defaults in preview and apply',async t=>{
    for(const [name,existing,expected,added] of [
        ['unrelated decisions',{other:true,denied:false},{other:true,denied:false,...defaultBuildPermissions},['@parcel/watcher','esbuild']],
        ['explicit denial',{esbuild:false},{esbuild:false,'@parcel/watcher':true},['@parcel/watcher']],
        ['all decided',{'@parcel/watcher':false,esbuild:true,other:false},{'@parcel/watcher':false,esbuild:true,other:false},[]],
        ['version and source selectors',{'esbuild@0.25.12':false,'@parcel/watcher@2.6.0':true},{'esbuild@0.25.12':false,'@parcel/watcher@2.6.0':true},[]],
        ['awaiting review',{esbuild:'set this to true or false'},{esbuild:'set this to true or false','@parcel/watcher':true},['@parcel/watcher']]
    ])await t.test(name,async t=>{
        const f=await fixture(t);
        await f.put('pnpm-workspace.yaml',{packages:[],allowBuilds:existing,custom:true});
        const before=await snapshot(f.root);
        const preview=JSON.parse((await success(f.run([...pin,'--dry-run','--json']))).stdout);
        assert.deepEqual(preview.buildPermissionsAdded,added);
        const report=await success(f.run([...pin,'--dry-run']));
        for(const dep of ['@parcel/watcher','esbuild'])
            assert.equal(report.stdout.includes('allow '+dep+' (migration default)'),added.includes(dep));
        assert.deepEqual(await snapshot(f.root),before);
        const real=JSON.parse((await success(f.run([...pin,'--json']))).stdout);
        assert.deepEqual(real,{...preview,dryRun:false});
        for(const file of ['pnpm-workspace.yaml',real.rootTemplate+'/pnpm-workspace.yaml'])
            assert.deepEqual(await f.doc(file),{packages:[],allowBuilds:expected,custom:true});
        const bytes=await f.read('pnpm-workspace.yaml');
        await rm(join(f.root,'pnpm-workspace.yaml'));
        await success(runCli(f.root,['update']));
        assert.deepEqual(await f.read('pnpm-workspace.yaml'),bytes);
    });
});

test('alternate build policies are retained for review without granting default permissions',async t=>{
    for(const [name,manifest,workspace] of [
        ['modern permissions',{},{permissions:{esbuild:{build:false,skills:false}}}],
        ['old pnpm deny',{},{neverBuiltDependencies:['esbuild']}],
        ['old pnpm ignored',{},{ignoredBuiltDependencies:['@parcel/watcher']}],
        ['old pnpm allow',{},{onlyBuiltDependencies:['custom']}],
        ['pnpm manifest policy',{pnpm:{allowBuilds:{esbuild:false}}},{}],
        ['Yarn decision',{dependenciesMeta:{esbuild:{built:false,optional:true}}},{}],
        ['explicit ignore scripts',{},{ignoreScripts:true}]
    ])await t.test(name,async t=>{
        const f=await fixture(t,{name:'example',packageManager:'yarn',...manifest});
        await f.put('pnpm-workspace.yaml',{packages:[],...workspace});
        const before=await snapshot(f.root);
        const preview=JSON.parse((await success(f.run([...pin,'--dry-run','--json']))).stdout);
        assert.deepEqual(preview.buildPermissionsAdded,[]);
        assert.ok(preview.warnings.some(w=>w.includes('Existing dependency build policy retained')));
        assert.deepEqual(await snapshot(f.root),before);
        const applied=JSON.parse((await success(f.run([...pin,'--json']))).stdout);
        assert.deepEqual(applied,{...preview,dryRun:false});
        assert.deepEqual(await f.doc('pnpm-workspace.yaml'),{packages:[],...workspace});
        assert.deepEqual(await f.doc(applied.rootTemplate+'/pnpm-workspace.yaml'),{packages:[],...workspace});
        assert.deepEqual(await f.doc('package.json'),{name:'example',packageManager:'pnpm@'+version,...manifest});
    });
});

test('allowBuilds is only added on supported pnpm versions; malformed policies fail before writes',async t=>{
    for(const [selected,expected] of [['10.25.0',[]],['10.26.0',['@parcel/watcher','esbuild']],['12.30.1',['@parcel/watcher','esbuild']]])await t.test(selected,async t=>{
        const f=await fixture(t);
        const r=JSON.parse((await success(f.run(['--pnpm-version',selected,'--json']))).stdout);
        assert.deepEqual(r.buildPermissionsAdded,expected);
        assert.equal(r.warnings.some(w=>w.includes('allowBuilds requires pnpm 10.26')),expected.length===0);
        assert.deepEqual((await f.doc('pnpm-workspace.yaml')).allowBuilds,expected.length?defaultBuildPermissions:undefined);
    });
    const f=await fixture(t);
    await f.put('pnpm-workspace.yaml',{packages:[],allowBuilds:['esbuild']});
    const before=await snapshot(f.root);
    for(const args of [pin,[...pin,'--dry-run']]){
        await failure(f.run(args),/allowBuilds: expected an object/);
        assert.deepEqual(await snapshot(f.root),before);
    }
});

test('version discovery is lazy, exact, reports its source and preserves existing pins',async t=>{
    for(const [name,manager,args,discovered,expected,source,calls] of [
        ['explicit','yarn@4',pin,'12.0.0','pnpm@'+version,'explicit',0],
        ['existing','pnpm@10.1.2',[],'12.0.0','pnpm@10.1.2','existing-pin',0],
        ['integrity pin','pnpm@10.1.2+sha512.abc',[],'12.0.0','pnpm@10.1.2+sha512.abc','existing-pin',0],
        ['explicit matches integrity pin','pnpm@11.25.0+sha512.abc',pin,'12.0.0','pnpm@11.25.0+sha512.abc','explicit',0],
        ['installed','yarn@4',[],'12.30.1','pnpm@12.30.1','installed',1],
        ['no manager',undefined,[],'12.30.1-rc.1','pnpm@12.30.1-rc.1','installed',1],
    ])await t.test(name,async t=>{
        const f=await fixture(t,{name:'demo',packageManager:manager});
        const before=await snapshot(f.root);let count=0;
        const overrides={discoverPnpmVersion:async()=>{count++;return discovered;}};
        const preview=JSON.parse((await success(f.run([...args,'--dry-run','--json'],overrides))).stdout);
        assert.equal(preview.packageManager,expected);assert.equal(preview.versionSource,source);
        assert.equal(count,calls);assert.deepEqual(await snapshot(f.root),before);
        const actual=JSON.parse((await success(f.run([...args,'--json'],overrides))).stdout);
        assert.deepEqual(actual,{...preview,dryRun:false});assert.equal(count,calls*2);
        assert.equal((await f.doc('package.json')).packageManager,expected);
    });
});
test('missing, malformed or failed version discovery fails safely without exposing probe output',async t=>{
    for(const probe of [async()=>undefined,async()=>'latest',async()=>'12.0.0\nPRIVATE_TOKEN',async()=>{throw Error('PRIVATE_TOKEN');}]){
        const f=await fixture(t);const before=await snapshot(f.root);
        const r=await failure(f.run(['--dry-run'],{discoverPnpmVersion:probe}),/install pnpm or specify --pnpm-version/i);
        assert.doesNotMatch(r.stderr,/PRIVATE_TOKEN/);assert.deepEqual(await snapshot(f.root),before);
    }
});

test('exotic policy preserves every explicit workspace, manifest and npmrc decision; registry-only and root-only projects retain defaults',async t=>{
    for(const [name,workspace,manifest,npmrc,wanted] of [
        ['workspace true',{blockExoticSubdeps:true},{},undefined,true],
        ['workspace false',{blockExoticSubdeps:false},{},undefined,false],
        ['workspace string',{blockExoticSubdeps:'false'},{},undefined,'false'],
        ['manifest policy',undefined,{pnpm:{blockExoticSubdeps:true}},undefined,undefined],
        ['npmrc policy',undefined,{},'block-exotic-subdeps=true\n//registry.example.org/:_authToken=SECRET',undefined],
        ['ordinary root only',undefined,{dependencies:{direct:'https://example.org/root.tgz'}},undefined,undefined]
    ])await t.test(name,async t=>{
        const f=await fixture(t,{name:'demo',packageManager:'yarn',...manifest});
        await f.put('a/module.laoban.yaml',{name:'a',language:'typescript'});
        await f.put('a/package.json',{name:'a',dependencies:{x:name==='ordinary root only'?'^1':'https://example.org/a.tgz'}});
        if(workspace)await f.put('pnpm-workspace.yaml',{packages:['a'],...workspace});
        if(npmrc)await f.put('.npmrc',npmrc);
        const before=await snapshot(f.root);
        const preview=JSON.parse((await success(f.run([...pin,'--dry-run','--json']))).stdout);
        assert.deepEqual(preview.exoticSubdepsAllowed,[]);
        assert.deepEqual(await snapshot(f.root),before);
        const real=await success(f.run(pin));
        assert.doesNotMatch(real.stdout,/SECRET|Exotic dependency compatibility: blockExoticSubdeps/);
        assert.equal((await f.doc('pnpm-workspace.yaml')).blockExoticSubdeps,wanted);
        assert.equal((await f.doc('.laoban/templates/workspace/pnpm-workspace.yaml')).blockExoticSubdeps,wanted);
        assert.doesNotMatch((await f.read('pnpm-workspace.yaml')).toString(),/# Added by Laoban migration/);
        if(manifest.pnpm)assert.deepEqual((await f.doc('package.json')).pnpm,manifest.pnpm);
        if(npmrc)assert.equal((await f.read('.npmrc')).toString(),npmrc);
        if(name!=='ordinary root only'&&wanted!==false)assert.match(real.stdout,/dependencies.x/);
    });
});

test('annotated workspace lists all detected sources deterministically, redacts credentials, and survives interruption and update',async t=>{
    const f=await fixture(t);
    await f.put('.laoban/version.yaml',{version:'2.3.4',alpha:0,beta:0,rc:0});
    for(const [name,deps] of [['z',{git:'git+https://git:SECRET@github.com/org/repo.git#SECRET'}],
        ['a',{xlsx:'https://user:SECRET@cdn.example.org/xlsx.tgz?token=SECRET#SECRET',local:'file:../x',custom:'custom:opaque'}]]){
        await f.put(name+'/module.laoban.yaml',{name,language:'typescript'});
        await f.put(name+'/package.json',{name,dependencies:deps});
    }
    await f.put('pnpm-workspace.yaml','# Existing workspace policy\npackages: [a, z]\n');
    const before=await snapshot(f.root);
    const preview=await success(f.run([...pin,'--dry-run','--json']));
    assert.doesNotMatch(preview.stdout,/SECRET/);
    const plan=JSON.parse(preview.stdout);
    assert.deepEqual(plan.exoticSubdepsAllowed.map(d=>[d.module,d.dependency]),[['a','xlsx'],['z','git']]);
    assert.deepEqual(findings(plan).map(d=>d.dependency),['custom','local']);
    assert.deepEqual(await snapshot(f.root),before);
    const native=nativeCommandServices(()=>{},()=>{}).packageManagerMigrationAccess(f.root);
    await failure(f.run(pin,{packageManagerMigrationAccess:()=>({...native,write:async(path,...args)=>{
        if(path==='package.json')throw Error('simulated I/O failure');
        return native.write(path,...args);
    }})}),/simulated I\/O failure/);
    const first=await f.read('pnpm-workspace.yaml');
    assert.match(first.toString(),/# Existing workspace policy/);
    assert.match(first.toString(),/# Source: https:\/\/cdn.example.org\/xlsx.tgz/);
    assert.match(first.toString(),/# Source: git\+https:\/\/github.com\/org\/repo.git/);
    assert.doesNotMatch(first.toString(),/SECRET/);
    await success(f.run(pin));
    const source=await f.read('.laoban/templates/workspace/pnpm-workspace.yaml');
    const ws=await f.read('pnpm-workspace.yaml');
    assert.match(source.toString(),/# Module: a[\s\S]*# Module: z/);
    assert.equal(source.toString().split('# Added by Laoban migration').length,2);
    assert.doesNotMatch(source.toString(),/SECRET/);
    assert.deepEqual(await f.doc('pnpm-workspace.yaml'),{packages:['a','z'],allowBuilds:defaultBuildPermissions,tag:'latest',blockExoticSubdeps:false});
    await rm(join(f.root,'pnpm-workspace.yaml'));
    await success(runCli(f.root,['update']));
    assert.deepEqual(await f.read('pnpm-workspace.yaml'),ws);
    assert.deepEqual(await f.read('.laoban/templates/workspace/pnpm-workspace.yaml'),source);
    assert.deepEqual(findings(await status(f)).map(d=>d.dependency),['custom','local']);
});

test('an incomplete preview alone cannot automatically relax workspace security',async t=>{
    const f=await fixture(t);
    await f.put('.laoban/laoban.yaml','name: example\ntemplates: templates\n');
    await f.put('.laoban/templates/broken/template.yaml','language: typescript\nfiles:\n  - file: package.json\n    parse: json\n    template: dollarsBrace\n');
    await f.put('.laoban/templates/broken/package.json','{"name":"${unknownVariable}"}');
    await f.put('a/module.laoban.yaml',{name:'a',template:'broken',language:'typescript'});
    await f.put('a/package.json',{name:'a',dependencies:{external:'https://example.org/fallback.tgz'}});
    const preview=JSON.parse((await success(f.run([...pin,'--dry-run','--json']))).stdout);
    assert.deepEqual(preview.exoticSubdepsAllowed,[]);
    assert.deepEqual(findings(preview).map(d=>d.dependency),['external']);
    await success(f.run(pin));
    assert.equal((await f.doc('pnpm-workspace.yaml')).blockExoticSubdeps,undefined);
});

test('unversioned migration copies the annotated workspace bytes and leaves unrelated policies intact',async t=>{
    const f=await fixture(t);
    await f.put('a/module.laoban.yaml',{name:'a',language:'typescript'});
    await f.put('a/package.json',{name:'a',dependencies:{x:'https://example.org/archive.tgz'}});
    await f.put('pnpm-workspace.yaml',{packages:['a'],allowBuilds:{esbuild:false},otherSetting:true});
    await success(f.run(pin));
    const ws=await f.read('pnpm-workspace.yaml');
    assert.deepEqual(await f.doc('pnpm-workspace.yaml'),{packages:['a'],allowBuilds:{esbuild:false,'@parcel/watcher':true},otherSetting:true,blockExoticSubdeps:false});
    assert.match(ws.toString(),/# Dependency: dependencies.x/);
    assert.deepEqual(ws,await f.read('.laoban/templates/workspace/pnpm-workspace.yaml'));
    await rm(join(f.root,'pnpm-workspace.yaml'));
    await success(runCli(f.root,['update']));
    assert.deepEqual(await f.read('pnpm-workspace.yaml'),ws);
});
