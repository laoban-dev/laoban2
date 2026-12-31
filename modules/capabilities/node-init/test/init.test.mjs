import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
// Ported from Haskell InitSpec: names, plans, memory preflight, directory
// selection, live edits, native install and force. Plus built-in ZIP catalogue.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,rm,stat,readdir,symlink,cp} from 'node:fs/promises';
import {tmpdir,homedir} from 'node:os';
import {join,dirname,delimiter,parse} from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
const {validProjectName,validDemoName,planInstallation,initialisationPlan,initialisationPlanAll,install,initialise}=require('@laoban/init');

const {createLocalInit,embeddedDemoSource,digest}=require('../src/index');
const {localFiles,decodeArchive}=require('@laoban/zip-io');
const {inspectLocalPath,readLocalDirectoryEntries,readLocalTextFile}=require('@laoban/filesystem-local');
const {listProjectFiles}=require('@laoban/directory-walker-local').createLocalWalker(readLocalDirectoryEntries,readLocalTextFile);
const {directoryDemoSource,installLocal,nukeLocal,defaultDemoSource}=createLocalInit(inspectLocalPath,readLocalDirectoryEntries,localFiles(listProjectFiles),decodeArchive);

const file=(path,contents)=>({path,bytes:Buffer.from(contents),modifiedAt:new Date(2000,0,1)});
const config=file('.laoban/laoban.yaml','parents: []\n');
const good=[file('src/main.ts','hello'),config];
const source=files=>({listDemos:async()=>({value:['typescript']}),loadDemo:async name=>name==='typescript'?{value:files}:{errors:['Unknown demo']}});
const plan=files=>{const result=planInstallation(files);assert.ok(result.value,result.errors?.join(';'));return result.value;};
const text=async path=>readFile(path,'utf8');
async function fixture(t){
    const root=await mkdtemp(join(tmpdir(),'laoban-init-'));t.after(()=>rm(root,{recursive:true,force:true}));
    return root;
}
test('Haskell live directory source uses walker, respects keeps/ignores, edits and deletion; full preflight before native install',async t=>{
    const root=await fixture(t),demos=join(root,'demos'),demo=join(demos,'typescript'),target=join(root,'target');
    const write=async(relative,contents)=>{const path=join(demo,relative);await mkdir(dirname(path),{recursive:true});await writeFile(path,contents);};
    for(const [p,content] of Object.entries({
        '.laobanKeep':'/.laoban/laoban.yaml\n/.laoban/bundles/**\n','.gitignore':'dist/\n*.log\n',
        '.laoban/laoban.yaml':'parents: [bundles/common]\n','.laoban/bundles/common.yaml':'scripts: {}\n',
        '.laoban/sessions/private.log':'private','.laoban/config.yaml':'secret','dist/out.js':'ignored',
        'node_modules/dep/index.js':'ignored','src/main.ts':'first'
    }))await write(p,content);
    await writeFile(join(demos,'README.md'),'not demo');
    const src=directoryDemoSource(demos);assert.deepEqual((await src.listDemos()).value,['typescript']);
    assert.ok((await src.loadDemo('standard')).errors);
    const selected=(await src.loadDemo('typescript')).value.map(f=>f.path);
    for(const path of ['.laobanKeep','.laoban/laoban.yaml','.laoban/bundles/common.yaml','src/main.ts'])assert.ok(selected.includes(path),path);
    for(const path of ['.laoban/config.yaml','.laoban/sessions/private.log','dist/out.js','node_modules/dep/index.js'])assert.ok(!selected.includes(path),path);
    await write('src/main.ts','changed');await write('src/new.ts','added');
    assert.ok((await src.loadDemo('typescript')).value.some(f=>f.path==='src/new.ts'));await rm(join(demo,'src/new.ts'));
    const p=(await initialisationPlan(src,'typescript')).value;assert.ok(!p.files.some(f=>f.path==='src/new.ts'));
    const installed=await installLocal(target,p);assert.deepEqual(installed.value.files,p.files.map(f=>f.path));
    assert.equal(await text(join(target,'src/main.ts')),'changed');await assert.rejects(stat(join(target,'dist')));
    assert.ok((await installLocal(target,p)).errors);assert.equal(await text(join(target,'src/main.ts')),'changed');
    await writeFile(join(target,'src/main.ts'),'stale');await writeFile(join(target,'notes.txt'),'unrelated');await rm(join(target,'.laoban/bundles/common.yaml'));
    assert.ok((await installLocal(target,p,'replace')).value);assert.equal(await text(join(target,'src/main.ts')),'changed');
    assert.equal(await text(join(target,'notes.txt')),'unrelated');assert.equal(await text(join(target,'.laoban/bundles/common.yaml')),'scripts: {}\n');
    const collision=join(root,'collision');await mkdir(join(collision,'src'),{recursive:true});await writeFile(join(collision,'src/main.ts'),'existing');
    assert.ok((await installLocal(collision,p)).errors);await assert.rejects(stat(join(collision,'.laoban')));
    await rm(join(collision,'src/main.ts'));await mkdir(join(collision,'src/main.ts'));
    assert.ok((await installLocal(collision,p,'replace')).errors);await assert.rejects(stat(join(collision,'.laoban')));
});
test('Haskell linked parent and target refused; outside directory untouched',async t=>{
    const root=await fixture(t),outside=join(root,'outside'),target=join(root,'target');
    await mkdir(outside);await mkdir(target);
    try{await symlink(outside,join(target,'src'),'junction');}catch(e){t.skip('Host does not allow directory links: '+e.message);return;}
    for(const policy of ['reject','replace'])assert.ok((await installLocal(target,plan(good),policy)).errors);
    assert.ok((await installLocal(join(target,'src'),plan(good),'replace')).errors);
    assert.deepEqual(await readdir(outside),[]);await assert.rejects(stat(join(target,'.laoban')));
});
test('packaged sources match live selected bytes, no machine config or generated artifacts, digest checks before install',async t=>{
    const root=await fixture(t),live=defaultDemoSource();
    const repository=fileURLToPath(new URL('../../../../',import.meta.url));
    const delivery=await readFile(join(repository,'.laoban','AI_DELIVERY.md'));
    const reviewPaths=await listProjectFiles(repository);
    assert.ok(reviewPaths.includes('.laoban/AI_DELIVERY.md'));
    for(const name of ['java','react','standard','typescript'])
        assert.ok(!reviewPaths.includes('demos/'+name+'/.laoban/AI_DELIVERY.md'),name+' must not duplicate root guide');
    const catalogue=join(root,'catalogue');
    const {packCatalogue}=await import('../scripts/pack-catalogue.mjs');
    await packCatalogue(live,catalogue,{valueOrThrow:require('@laoban/errors').valueOrThrow,encodeArchive:require('@laoban/zip-io').encodeArchive,initialisationPlan,digest});
    const embedded=embeddedDemoSource(decodeArchive,catalogue);
    assert.deepEqual((await defaultDemoSource().listDemos()).value,['java','react','standard','typescript']);
    assert.deepEqual((await embedded.listDemos()).value,['java','react','standard','typescript']);
    for(const name of ['java','react','standard','typescript']){
        const a=(await initialisationPlan(live,name)).value,b=(await initialisationPlan(embedded,name)).value;
        assert.deepEqual(b.files.map(f=>f.path),a.files.map(f=>f.path));
        for(const [i,f] of b.files.entries())assert.deepEqual(f.bytes,a.files[i].bytes,`${name}: packaged ${join(catalogue,name+'.zip')} resource ${f.path} differs from live source; rebuild catalogue`);
        assert.ok(b.files.some(f=>f.path.startsWith('.laoban/templates/')&&f.path.endsWith('/template.yaml')));
        const keep=Buffer.from(b.files.find(f=>f.path==='.laobanKeep').bytes).toString('utf8').split(/\r?\n/);
        assert.deepEqual(Buffer.from(b.files.find(f=>f.path==='.laoban/AI_DELIVERY.md').bytes),delivery,`${name}: packaged ${join(catalogue,name+'.zip')} guide differs from ${join(repository,'.laoban','AI_DELIVERY.md')}; rebuild catalogue`);
        for(const path of ['/.laoban/components.yaml','/.laoban/debt-types.yaml','/.laoban/debt.yaml','/.laoban/AI_DELIVERY.md'])
            assert.ok(keep.includes(path),name+' packaged keep rules omit '+path);
        if(name==='standard'||name==='typescript')assert.ok(b.files.some(f=>f.path==='.laoban/config.example.yaml'));
        if(name==='typescript')assert.ok(b.files.some(f=>f.path==='.laoban/reporters/node-test-json.mjs'));
        assert.ok(!b.files.some(f=>/^(?:modules\/[^/]+\/)?(?:package\.json|tsconfig\.json|pom\.xml|index\.html)$/.test(f.path)),name+' includes generated files');
        if(name==='react')assert.ok(!b.files.some(f=>f.path==='modules/web/pnpm-workspace.yaml'));
        assert.ok(!b.files.some(f=>f.path==='.laoban/config.yaml'||f.path.split('/').includes('node_modules')||f.path.split('/').includes('dist')));
    }
    const copied=join(root,'packaged');await cp(catalogue,copied,{recursive:true});
    const standalone=embeddedDemoSource(decodeArchive,copied);assert.ok((await standalone.loadDemo('typescript')).value);
    await writeFile(join(copied,'typescript.zip'),'corrupt');
    assert.match((await standalone.loadDemo('typescript')).errors[0],/checksum/);
    assert.ok((await standalone.loadDemo('unknown')).errors);
    assert.ok((await embeddedDemoSource(decodeArchive,join(root,'missing')).listDemos()).errors);
});

test('demo packaging command uses sources and writes only the generated dist catalogue',async t=>{
    const root=await fixture(t),project=fileURLToPath(new URL('..',import.meta.url));
    const module=join(root,'modules','capabilities','node-init');
    await mkdir(module,{recursive:true});
    for(const dir of ['src','scripts'])await cp(join(project,dir),join(module,dir),{recursive:true});
    for(const name of ['standard','typescript']){
        const src=join(root,'demos',name);await mkdir(join(src,'.laoban'),{recursive:true});
        await writeFile(join(src,'.laobanKeep'),'/.laoban/laoban.yaml\n');
        await writeFile(join(src,'.laoban','laoban.yaml'),'name: '+name+'\n');
    }
    await mkdir(join(root,'.laoban'),{recursive:true});
    await writeFile(join(root,'.laoban','AI_DELIVERY.md'),'authoritative guide');
    const live=directoryDemoSource(join(root,'demos'),root);
    const guide=join(root,'.laoban','AI_DELIVERY.md');
    await writeFile(guide,'updated authoritative guide');
    for(const name of ['standard','typescript']){
        const loaded=await live.loadDemo(name);
        assert.equal(Buffer.from(loaded.value.find(f=>f.path==='.laoban/AI_DELIVERY.md').bytes).toString(),'updated authoritative guide');
    }
    await rm(guide);
    assert.match((await live.loadDemo('standard')).errors[0],/Missing authoritative resource.*restore the root AI delivery guide/);
    await writeFile(guide,'authoritative guide');
    const manifest=JSON.parse(await text(join(project,'package.json')));
    const [node,...args]=manifest.scripts['package-demos'].split(' ');
    assert.equal(node,'node');
    const workspace=fileURLToPath(new URL('../../../../',import.meta.url));
    await mkdir(join(root,'.laoban'),{recursive:true});
    await cp(join(workspace,'.laoban','tools'),join(root,'.laoban','tools'),{recursive:true});
    await assert.rejects(stat(join(module,'dist')),{code:'ENOENT'});
    const result=spawnSync(process.execPath,args,{cwd:module,encoding:'utf8',env:{...process.env,
        TS_NODE_PROJECT:join(workspace,'tsconfig.json'),
        NODE_PATH:[join(project,'node_modules'),join(workspace,'node_modules'),process.env.NODE_PATH].filter(Boolean).join(delimiter)}});
    assert.equal(result.status,0,result.stderr||String(result.error));
    const catalogue=embeddedDemoSource(decodeArchive,join(module,'dist','demos'));
    assert.deepEqual((await catalogue.listDemos()).value,['standard','typescript']);
    assert.equal(Buffer.from((await catalogue.loadDemo('typescript')).value.find(f=>f.path==='.laoban/AI_DELIVERY.md').bytes).toString(),'authoritative guide');
    await assert.rejects(stat(join(module,'src','demos')),{code:'ENOENT'});
});

test('Haskell nuke clears unrelated, hidden and conflicting entries; retains target and source',async t=>{
    const root=await fixture(t),demos=join(root,'demos'),target=join(root,'target');
    await mkdir(join(demos,'typescript'),{recursive:true});await writeFile(join(demos,'typescript','source'),'keep source');
    await mkdir(join(target,'src','main.ts'),{recursive:true});await mkdir(join(target,'.git'));await mkdir(join(target,'old'));
    for(const p of ['notes.txt','.hidden','.git/config','old/out'])await writeFile(join(target,p),'old');
    const p=plan(good);
    for(const unsafe of [parse(root).root,homedir(),root,demos,join(demos,'typescript')]){
        assert.ok((await nukeLocal(unsafe,p,[demos])).errors,unsafe);
        assert.equal(await text(join(target,'notes.txt')),'old');
    }
    assert.ok((await nukeLocal(target,{...p,projectDirectories:['..']},[demos])).errors);
    assert.equal(await text(join(target,'notes.txt')),'old');
    const fileTarget=join(root,'file');await writeFile(fileTarget,'keep');
    assert.ok((await nukeLocal(fileTarget,p,[demos])).errors);
    assert.equal(await text(fileTarget),'keep');
    const result=await nukeLocal(target,p,[demos]);assert.ok(result.value,result.errors);
    assert.deepEqual(await readdir(target),['.laoban','src']);
    assert.equal(await text(join(target,'src/main.ts')),'hello');
    assert.equal(await text(join(demos,'typescript','source')),'keep source');
    // A missing target is also supported, and common prefixes are not overlap.
    assert.ok((await nukeLocal(join(root,'demos-new'),p,[demos])).value);
});
test('Haskell nuke rejects linked targets and ancestors, removes nested links without following them',async t=>{
    const root=await fixture(t),outside=join(root,'outside'),target=join(root,'target');
    await mkdir(outside);await mkdir(target);await writeFile(join(outside,'untouched'),'keep');
    try{await symlink(outside,join(target,'src'),'junction');}catch(e){t.skip('Host does not allow directory links: '+e.message);return;}
    const p=plan(good);
    for(const dir of [join(target,'src'),join(target,'src','child')])assert.ok((await nukeLocal(dir,p)).errors);
    assert.equal(await text(join(outside,'untouched')),'keep');
    assert.ok((await nukeLocal(target,p)).value);
    assert.equal(await text(join(target,'src/main.ts')),'hello');
    assert.deepEqual(await readdir(outside),['untouched']);
});
test('batch nuke preflights every child, preserves parent and siblings, and rejects special entries',async t=>{
    const root=await fixture(t),parent=join(root,'examples'),alpha=join(parent,'alpha'),zeta=join(parent,'zeta');
    await mkdir(alpha,{recursive:true});await writeFile(join(alpha,'old'),'keep until safe');
    await writeFile(zeta,'blocking file');await writeFile(join(parent,'notes'),'unrelated');
    const {value:p}=await initialisationPlanAll({listDemos:async()=>({value:['zeta','alpha']}),loadDemo:async()=>({value:good})});
    assert.deepEqual(p.projectDirectories,['alpha','zeta']);
    assert.ok((await nukeLocal(parent,p)).errors);
    assert.equal(await text(join(alpha,'old')),'keep until safe');
    await rm(zeta);await mkdir(zeta);
    if(process.platform!=='win32'){
        const fifo=join(zeta,'fifo'),mkfifo=spawnSync('mkfifo',[fifo]);
        if(mkfifo.status===0){
            assert.match((await nukeLocal(parent,p)).errors.join(' '),/unsupported/);
            assert.equal(await text(join(alpha,'old')),'keep until safe');
            await rm(fifo);
        }
    }
    assert.ok((await nukeLocal(parent,p)).value);
    assert.equal(await text(join(parent,'notes')),'unrelated');
    for(const dir of [alpha,zeta]){assert.equal(await text(join(dir,'src/main.ts')),'hello');await assert.rejects(stat(join(dir,'old')));}
});
