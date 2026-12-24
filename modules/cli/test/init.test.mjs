import {createRequire} from 'node:module';
const sourcePreload=['--conditions=development',createRequire(import.meta.url).resolve('ts-node/dist/bin.js'),'--transpile-only','--project',fileURLToPath(new URL('../../../tsconfig.json',import.meta.url))];
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,readFile,writeFile,rm,readdir,stat} from 'node:fs/promises';
import {tmpdir,availableParallelism} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';
const cli=fileURLToPath(new URL('../src/index.ts',import.meta.url));
async function fixture(t){
    const root=await mkdtemp(join(tmpdir(),'laoban-init-cli-'));t.after(()=>rm(root,{recursive:true,force:true}));
    const run=(...args)=>spawnSync(process.execPath,[...sourcePreload,cli,...args],{cwd:root,encoding:'utf8',timeout:60000});
    const success=(...args)=>{const result=run(...args);assert.equal(result.status,0,result.stderr||result.error?.message);return result.stdout;};
    return {root,run,success};
}
test('packaged init: catalogue, TypeScript by default, demo aliases, missing parents, plan can run immediately',async t=>{
    const {root,success,run}=await fixture(t);
    assert.equal(success('init','--list'),'java\nreact\nstandard\ntypescript\n');assert.deepEqual(await readdir(root),[]);
    assert.match(success('init','--demo','standard','--directory','new'),/Initialised standard/);
    const standard=join(root,'new','standard');
    assert.ok((await stat(join(standard,'.laoban','laoban.yaml'))).isFile());
    assert.ok((await stat(join(standard,'.laoban','config.example.yaml'))).isFile());
    await assert.rejects(stat(join(standard,'.laoban','config.yaml')));
    const target=join(root,'new','typescript');assert.match(success('init','--demo-typescript','--directory',join(root,'new')),/Initialised typescript/);
    const plan=JSON.parse(success('check','--directory',target,'--plan','normalised','--json'));assert.equal(plan.nodes.length,5);
    assert.deepEqual(plan.options,{mode:'make',clean:false});
    assert.deepEqual(plan.nodes.map(n=>n.action.command),['pnpm -r run build',...Array(3).fill('rmFile(.node-test-state.json)'),'pnpm -r --if-present run test --test-rerun-failures=".node-test-state.json"']);
    assert.equal(plan.nodes.filter(n=>n.target.scope==='workspace').length,2);
    const runPwd=success('pwd','--directory',target,'--debug','--focus','scripts');
    assert.ok(runPwd.includes('Maximum local workers: '+availableParallelism()+' (CPU default)'),runPwd);
    assert.match(success('init','another'),/Initialised typescript/);
    assert.ok((await stat(join(root,'another','pnpm-lock.yaml'))).isFile());
    assert.match(success('init'),/Initialised typescript/);
    assert.ok((await stat(join(root,'typescript','pnpm-lock.yaml'))).isFile());
    assert.match(success('init','--directory','examples'),/Initialised typescript/);
    assert.ok((await stat(join(root,'examples','typescript','pnpm-lock.yaml'))).isFile());
    assert.match(success('init','named-react','--demo','react','--directory','examples'),/Initialised react/);
    await assert.rejects(stat(join(root,'examples','named-react','modules','web','package.json')));
    await assert.rejects(stat(join(root,'examples','.laoban')));
    assert.ok((await stat(join(target,'pnpm-lock.yaml'))).isFile());
    await assert.rejects(stat(join(target,'node_modules')));
    const local=join(target,'.laoban','config.yaml');await writeFile(local,'local:\n  workers: 2\n');
    assert.match(success('pwd','--directory',target,'--debug','--focus','scripts'),/Maximum local workers: 2 \(\.laoban\/config\.yaml\)/);
    assert.match(success('pwd','--directory',target,'-w','3','--debug','--focus','scripts'),/Maximum local workers: 3 \(--workers\)/);
    assert.notEqual(run('init','--demo','typescript','--directory',join(root,'new')).status,0);
    await writeFile(join(target,'notes.txt'),'unrelated');
    assert.match(success('init','--demo','typescript','--directory',join(root,'new'),'--force'),/Initialised typescript/);
    assert.equal(await readFile(local,'utf8'),'local:\n  workers: 2\n');assert.equal(await readFile(join(target,'notes.txt'),'utf8'),'unrelated');
});
test('Haskell list/selection flag conflicts and invalid names do not create target',async t=>{
    const {root,run}=await fixture(t);
    for(const options of [
        ['--list','--demo-typescript'],['--list','--demo','standard'],['--list','--directory','new'],
        ['--list','--force'],['--list','project'],['--demo-typescript','--demo','standard'],['--demo','../escape'],
        ['--demo','unknown'],['..'],['../outside'],['a/b'],['a\\b'],['CON'],['C:demo'],['two','names'],['--nuke'],['--demo-root','missing'],['--directory']
    ]){
        const result=run('init',...options);assert.notEqual(result.status,0,options.join(' '));assert.ok(result.stderr);assert.deepEqual(await readdir(root),[]);
    }
});
test('Haskell live catalogue option, repeat/force, preflight late conflict, explicit current directory',async t=>{
    const {root,success,run}=await fixture(t),demo=join(root,'catalogue','custom');
    await mkdir(join(demo,'.laoban'),{recursive:true});await mkdir(join(demo,'src'));
    await writeFile(join(demo,'.laobanKeep'),'/.laoban/laoban.yaml\n');
    await writeFile(join(demo,'.laoban','laoban.yaml'),'name: custom\n');
    await writeFile(join(demo,'src','main.ts'),'first');
    const args=['--demo-root','catalogue'];
    assert.equal(success('init',...args,'--list'),'custom\n');
    await mkdir(join(root,'collision','src'),{recursive:true});await writeFile(join(root,'collision','src','main.ts'),'keep');
    assert.notEqual(run('init','.',...args,'--demo','custom','--directory','collision').status,0);
    await assert.rejects(stat(join(root,'collision','.laoban')));
    success('init','dest',...args,'--demo','custom');
    await writeFile(join(demo,'src','main.ts'),'changed');
    success('init','dest',...args,'--demo','custom','--force');
    assert.equal(await readFile(join(root,'dest','src','main.ts'),'utf8'),'changed');
    success('init',...args,'--demo','custom');assert.equal(await readFile(join(root,'custom','src','main.ts'),'utf8'),'changed');
    success('init','.',...args,'--demo','custom');assert.equal(await readFile(join(root,'src','main.ts'),'utf8'),'changed');
    success('init','--all',...args,'--directory','batch');
    assert.deepEqual(await readdir(join(root,'batch')),['custom']);
    assert.equal(await readFile(join(root,'batch','custom','src','main.ts'),'utf8'),'changed');
});

test('initialised demos contain their actual templates and can regenerate managed files safely',async t=>{
    const {root,success}=await fixture(t);
    for(const [demo,folder,template,target] of [
        ['typescript','modules/domain','library','package.json'],
        ['java','modules/app','maven','pom.xml'],
        ['react','modules/web','react','index.html']
    ]){
        const dir=join(root,demo);
        success('init','--demo',demo,'--directory',root);
        const generated=join(dir,folder,target);
        const metadata=join(dir,folder,'module.laoban.yaml');
        const before=await readFile(metadata);
        assert.ok((await stat(join(dir,'.laoban','templates',template,'template.yaml'))).isFile());
        await assert.rejects(stat(generated),{code:'ENOENT'});
        const preview=JSON.parse(success('update','--directory',dir,'--dry-run','--json'));
        assert.ok(preview.modules.flatMap(m=>m.files).some(f=>f.target===target&&f.action==='create'));
        await assert.rejects(stat(generated),{code:'ENOENT'});
        success('update','--directory',dir);
        const original=await readFile(generated,'utf8');
        await writeFile(generated,'old contents');
        success('update','--directory',dir);
        assert.equal(await readFile(generated,'utf8'),original);
        if(demo==='typescript'){
            const pkg=JSON.parse(await readFile(generated,'utf8'));
            assert.equal(pkg.name,'@demo/domain');assert.equal(pkg.dependencies['@demo/utilities'],'workspace:*');
        }
        if(demo==='java')assert.match(await readFile(generated,'utf8'),/<artifactId>app<\/artifactId>/);
        const repeated=JSON.parse(success('update','--directory',dir,'--dry-run','--json'));
        assert.ok(repeated.modules.flatMap(m=>m.files).every(f=>f.action==='unchanged'));
        assert.deepEqual(await readFile(metadata),before);
        if(demo!=='java'){
            const env=join(dir,folder,'.env');assert.match(await readFile(env,'utf8'),/NPM_TOKEN=\n/);
            await writeFile(env,'NPM_TOKEN=fixture-placeholder\n');
            success('update','--directory',dir);assert.equal(await readFile(env,'utf8'),'NPM_TOKEN=fixture-placeholder\n');
            const publish=JSON.parse(success('publish','--directory',dir,'--dry-run','--json'));
            assert.ok(!publish.nodes.some(n=>n.action.executor==='npm-publish'));
            await writeFile(metadata,before.toString()+'\npublish: true\ncontributions:\n  package.json:\n    private: false\n');
            success('update','--directory',dir);
            const enabled=JSON.parse(success('publish','--directory',dir,'--dry-run','--json'));
            assert.ok(enabled.nodes.some(n=>n.action.executor==='npm-publish'&&n.action.command==='pnpm publish --ignore-scripts'));
        }
        assert.ok(JSON.parse(success('check','--directory',dir,'--build','--dry-run','--json')).nodes.length>0);
    }
});

test('init --all creates one child per demo, preflights the whole batch and keeps siblings',async t=>{
    const {root,success,run}=await fixture(t);
    const parent=join(root,'examples');
    const names=['java','react','standard','typescript'];
    assert.match(success('init','--all','--directory','examples'),/Initialised all demos/);
    assert.deepEqual((await readdir(parent)).sort(),names);
    for(const name of names)assert.ok((await stat(join(parent,name,'.laoban','laoban.yaml'))).isFile());
    await assert.rejects(stat(join(parent,'.laoban')));
    await writeFile(join(parent,'notes.txt'),'keep');
    await writeFile(join(parent,'typescript','notes.txt'),'module note');
    assert.notEqual(run('init','--all','--directory',parent).status,0);
    success('init','--all','--directory',parent,'--force');
    assert.equal(await readFile(join(parent,'notes.txt'),'utf8'),'keep');
    assert.equal(await readFile(join(parent,'typescript','notes.txt'),'utf8'),'module note');
    success('init','--all');
    for(const name of names)assert.ok((await stat(join(root,name,'.laoban','laoban.yaml'))).isFile());
    const blocked=join(root,'blocked');
    await mkdir(join(blocked,'typescript'),{recursive:true});
    await writeFile(join(blocked,'typescript','README.md'),'existing');
    assert.notEqual(run('init','--all','--directory',blocked).status,0);
    assert.deepEqual(await readdir(blocked),['typescript']);
    assert.equal(await readFile(join(blocked,'typescript','README.md'),'utf8'),'existing');
    for(const args of [['my-app'],['.'],['--demo','java'],['--demo-typescript'],['--list']]){
        const invalid=run('init','--all','--directory','invalid',...args);
        assert.notEqual(invalid.status,0,args.join(' '));
        assert.match(invalid.stderr,/--all/);
        await assert.rejects(stat(join(root,'invalid')));
    }
});

test('Haskell nuke requires explicit confirmation, invalid demo leaves target intact, valid nuke resets only the target',async t=>{
    const {root,success,run}=await fixture(t);
    const demo=join(root,'catalogue','broken');await mkdir(demo,{recursive:true});await writeFile(join(demo,'README.md'),'invalid');
    const dir=join(root,'examples','myapp');
    assert.match(success('init','myapp','--directory','examples'),/Next: run laoban update/);
    await writeFile(join(dir,'notes.txt'),'keep');await writeFile(join(dir,'.hidden'),'hidden');
    success('update','--directory',dir);
    const generated=join(dir,'modules','domain','package.json');
    assert.ok((await stat(generated)).isFile());
    const base=['myapp','--directory','examples'];
    for(const args of [
        [...base,'--nuke'],['myapp','--force','--nuke'],['--list','--force','--nuke'],
        [...base,'--force','--nuke','--demo','missing'],
        [...base,'--force','--nuke','--demo-root','catalogue','--demo','broken']
    ]){
        const failed=run('init',...args);assert.notEqual(failed.status,0,args.join(' '));assert.ok(failed.stderr);
        assert.equal(await readFile(join(dir,'notes.txt'),'utf8'),'keep');
        assert.ok((await stat(generated)).isFile());
    }
    const custom=join(root,'catalogue','valid');await mkdir(join(custom,'.laoban'),{recursive:true});
    await writeFile(join(custom,'.laobanKeep'),'/.laoban/laoban.yaml\n');
    await writeFile(join(custom,'.laoban','laoban.yaml'),'name: valid\n');
    assert.notEqual(run('init','.','--demo-root','catalogue','--demo','valid','--directory','catalogue','--force','--nuke').status,0);
    assert.equal(await readFile(join(custom,'.laoban','laoban.yaml'),'utf8'),'name: valid\n');
    assert.notEqual(run('init','--all','--demo-root','catalogue','--directory','examples','--force','--nuke').status,0);
    assert.equal(await readFile(join(dir,'notes.txt'),'utf8'),'keep');
    success('init',...base,'--force','--nuke');
    await assert.rejects(stat(join(dir,'notes.txt')));await assert.rejects(stat(join(dir,'.hidden')));
    await assert.rejects(stat(generated));assert.ok((await stat(join(dir,'.laoban','laoban.yaml'))).isFile());
    success('init','--all','--directory','examples','--force','--nuke');
    await writeFile(join(root,'examples','java','old'),'old');
    await writeFile(join(root,'examples','notes'),'keep');
    success('init','--all','--directory','examples','--force','--nuke');
    await assert.rejects(stat(join(root,'examples','java','old')));
    assert.equal(await readFile(join(root,'examples','notes'),'utf8'),'keep');
    assert.ok((await stat(join(dir,'.laoban','laoban.yaml'))).isFile());
});

test('initialised demos share the release lifecycle and TypeScript/React supply preparation, publication and cleanup',async t=>{
    const {root,success}=await fixture(t);
    success('init','--all','--directory','release-demos');
    const base=join(root,'release-demos');
    const common=await readFile(join(base,'typescript','.laoban','bundles','common.yaml'),'utf8');
    for(const demo of ['java','react','standard']){
        const other=await readFile(join(base,demo,'.laoban','bundles','common.yaml'),'utf8');
        assert.equal(other.slice(other.indexOf('  # Publication')),common.slice(common.indexOf('  # Publication')));
    }
    for(const demo of ['typescript','react']){
        const directory=join(base,demo);
        const plan=JSON.parse(success('publish','--directory',directory,'--dry-run','--json'));
        assert.ok(plan.nodes.some(n=>n.action.command==='laoban preparePublish --build'));
        assert.ok(plan.nodes.some(n=>n.action.command==='laoban publishPackages --build'));
        assert.equal(plan.nodes.at(-1).action.command,'laoban cleanupRelease --build');
        const prepare=JSON.parse(success('preparePublish','--build','--directory',directory,'--dry-run','--json'));
        assert.ok(prepare.nodes.some(n=>n.action.command==='laoban check --build'));
        const cleanup=JSON.parse(success('cleanupRelease','--directory',directory,'--dry-run','--json'));
        assert.ok(cleanup.nodes.length);assert.ok(cleanup.nodes.every(n=>n.action.command==='rmDir(dist)'));
        const initial=JSON.parse(success('publishPackages','--build','--directory',directory,'--dry-run','--json'));
        assert.equal(initial.nodes.length,0,'fresh examples must not enable publication');
        const folder=demo==='react'?'modules/web':'modules/utilities';
        const marker=join(directory,folder,'module.laoban.yaml');
        const original=await readFile(marker,'utf8');assert.match(original,/publish: false/);
        await writeFile(marker,original.replace(/^publish: false\r?\n/m,''));
        const expected=demo==='react'?['web']:['@demo/utilities'];
        if(demo==='typescript'){
            const domain=join(directory,'modules/domain/module.laoban.yaml');
            await writeFile(domain,(await readFile(domain,'utf8')).replace('publish: false','publish: true'));
            expected.push('@demo/domain');
        }
        const enabled=JSON.parse(success('publishPackages','--build','--directory',directory,'--dry-run','--json'));
        assert.deepEqual(enabled.nodes.map(n=>n.target.module).sort(),expected.sort());
        const prepared=JSON.parse(success('preparePublish','--build','--directory',directory,'--dry-run','--json'));
        assert.deepEqual(prepared.nodes.filter(n=>n.action.executor==='npm-prepare').map(n=>n.target.module).sort(),expected.sort());
    }
});
