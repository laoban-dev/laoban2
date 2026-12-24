import {createRequire} from 'node:module';
const sourcePreload=['--conditions=development',createRequire(import.meta.url).resolve('ts-node/dist/bin.js'),'--transpile-only','--project',fileURLToPath(new URL('../../../tsconfig.json',import.meta.url))];
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
test("source CLI starts", () => {
  const cli = fileURLToPath(new URL("../src/index.ts", import.meta.url));
  assert.match(execFileSync(process.execPath, [...sourcePreload,cli], {encoding: "utf8"}), /Usage: laoban/);
});

import {mkdtemp, writeFile, mkdir, readFile, rm, cp} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join, basename} from 'node:path';
import {unzipSync} from 'fflate';
test('zip CLI uses Git root and walker selection, including authored Laoban configuration',async t=>{
    const root=await mkdtemp(join(tmpdir(),'laoban-cli-'));t.after(()=>rm(root,{recursive:true,force:true}));
    execFileSync('git',['init','-q',root]);
    await mkdir(join(root,'modules'));await mkdir(join(root,'.laoban'));
    await writeFile(join(root,'.gitignore'),'*.zip\n*.log\n');
    await writeFile(join(root,'.laobanKeep'),'/.laoban/laoban.yaml\n');
    await writeFile(join(root,'.laoban','laoban.yaml'),'name: sample\n');
    await writeFile(join(root,'.laoban','config.yaml'),'private');
    await writeFile(join(root,'modules','a.ts'),'export {}');
    await writeFile(join(root,'modules','private.log'),'not included');
    const cli=fileURLToPath(new URL('../src/index.ts',import.meta.url));
    const first=execFileSync(process.execPath,[...sourcePreload,cli,'zip','--directory',join(root,'modules')],{encoding:'utf8'}).trim();
    const second=execFileSync(process.execPath,[...sourcePreload,cli,'zip'],{cwd:join(root,'modules'),encoding:'utf8'}).trim();
    assert.match(basename(first),/-001\.zip$/);assert.match(basename(second),/-002\.zip$/);
    const archive=unzipSync(await readFile(second));
    assert.deepEqual(Object.keys(archive).sort(),['.gitignore','.laoban/laoban.yaml','.laobanKeep','modules/a.ts'].sort());
    assert.equal(Buffer.from(archive['modules/a.ts']).toString(),'export {}');
});

test('global help and nested command help describe observations; bad syntax exits nonzero', () => {
    const cli=fileURLToPath(new URL('../src/index.ts',import.meta.url));
    const run=(...args)=>spawnSync(process.execPath,[...sourcePreload,cli,...args],{encoding:'utf8'});
    for(const args of [['--help'],['zip','--help'],['admin','systems','--help']]){
        const result=run(...args);assert.equal(result.status,0);assert.match(result.stdout,/--metrics/);assert.match(result.stdout,/--profile/);assert.match(result.stdout,/--focus/);assert.equal(result.stderr,'');
    }
    for(const args of [['unknown'],['zip','--directory'],['zip','extra'],['zip','--typo'],['zip','--focus'],['zip','--focus','laoban:unknown']]){
        const result=run(...args);assert.notEqual(result.status,0,args.join(' '));assert.ok(result.stderr);
    }
    const systems=run('admin','systems');
    assert.equal(systems.status,0,systems.stderr);
    assert.equal(systems.stderr,'');
    assert.deepEqual(systems.stdout.trim().split(/\r?\n/).map(line=>line.split(':')[0]),
        ['clean','config','files','module-graph','modules','scripts','update','variables','zip']);
});

test('actual ZIP reports metrics and profile; focus independent of enablement and position', async t => {
    const root=await mkdtemp(join(tmpdir(),'laoban-observed-'));t.after(()=>rm(root,{recursive:true,force:true}));
    execFileSync('git',['init','-q',root]);
    await writeFile(join(root,'.gitignore'),'*.zip\n*.log\n');
    await writeFile(join(root,'a.txt'),'include');
    await writeFile(join(root,'b.log'),'ignore');
    const cli=fileURLToPath(new URL('../src/index.ts',import.meta.url));
    const run=(...args)=>spawnSync(process.execPath,[...sourcePreload,cli,...args],{cwd:root,encoding:'utf8'});
    const all=run('--metrics','zip','--profile','--debug');
    assert.equal(all.status,0,all.stderr);assert.match(all.stdout,/\[zip\]/);assert.match(all.stdout,/\[files\]/);
    assert.match(all.stdout,/zip: 1\n/);assert.match(all.stdout,/zip.files.zipped: 2\n/);assert.match(all.stdout,/files.ignored: 1\n/);
    for(const label of ['zip.total','zip.write','files.walk','files.read','files.read.file'])assert.ok(all.stdout.includes(label),label);
    const files=run('zip','--metrics','--profile','--debug','--focus','laoban:files');
    assert.equal(files.status,0,files.stderr);assert.match(files.stdout,/\[files\]/);assert.doesNotMatch(files.stdout,/\[zip\]|zip.files.zipped|zip.total|zip.write/);
    const zip=run('--focus','zip','zip','--metrics','--profile');
    assert.equal(zip.status,0,zip.stderr);assert.match(zip.stdout,/zip.files.zipped: 2/);assert.doesNotMatch(zip.stdout,/files\.walk|files\.ignored|\[zip\]/);
    const quiet=run('zip','--focus','files');assert.equal(quiet.status,0);assert.match(quiet.stdout.trim(),/\.zip$/);assert.equal(quiet.stdout.trim().split('\n').length,1);
});

test('ZIP failure is not swallowed and still reports attempt, failure and duration', async t => {
    const root=await mkdtemp(join(tmpdir(),'laoban-no-git-'));t.after(()=>rm(root,{recursive:true,force:true}));
    const cli=fileURLToPath(new URL('../src/index.ts',import.meta.url));
    const result=spawnSync(process.execPath,[...sourcePreload,cli,'zip','--directory',join(root,'does-not-exist'),'--metrics','--profile'],{encoding:'utf8'});
    assert.notEqual(result.status,0);assert.ok(result.stderr);assert.match(result.stdout,/zip: 1\n/);assert.match(result.stdout,/zip.failure: 1\n/);assert.match(result.stdout,/zip.total/);assert.doesNotMatch(result.stdout,/zip.files.zipped/);
});

test('configured invocation, ad-hoc execution, selection, composed dry run and failure policy',async t=>{
    const root=await mkdtemp(join(tmpdir(),'laoban-scripts-'));t.after(()=>rm(root,{recursive:true,force:true}));
    await mkdir(join(root,'.laoban'));
    await writeFile(join(root,'.laoban','laoban.yaml'),`name: sample
scripts:
  prepare:
    description: Create output
    script: file:mkDir(out)
  check:
    description: Compose work
    script:
      - script:prepare
      - command: echo \${moduleName}
      - command: file:mkDir(never)
        guard: false
  hard:
    description: Hard failure
    script:
      - shell:exit 7
      - file:mkDir(blocked)
  soft:
    description: Soft failure
    script:
      - command: shell:exit 8
        stopOnError: false
      - file:mkDir(continued)
  arg:
    description: Argument substitution
    script: echo \${args0}
`);
    for(const name of ['a','b']){
        await mkdir(join(root,name));await writeFile(join(root,name,'module.laoban.yaml'),'name: '+name+'\n');
    }
    const cli=fileURLToPath(new URL('../src/index.ts',import.meta.url));
    const run=(...args)=>spawnSync(process.execPath,[...sourcePreload,cli,...args],{cwd:root,encoding:'utf8'});
    const dry=run('check','--dry-run','--json');assert.equal(dry.status,0,dry.stderr);
    const plan=JSON.parse(dry.stdout);assert.equal(plan.nodes.length,4);assert.equal(plan.skipped.length,2);
    const {stat}=await import('node:fs/promises');
    await assert.rejects(stat(join(root,'a','out')));
    const executed=run('check');assert.equal(executed.status,0,executed.stderr);
    assert.match(executed.stdout,/a/);assert.match(executed.stdout,/b/);
    assert.equal((await stat(join(root,'a','out'))).isDirectory(),true);
    await assert.rejects(stat(join(root,'a','never')));
    const local=run('script','arg','hello','--directory',join(root,'a'));
    assert.equal(local.status,0,local.stderr);assert.equal(local.stdout.trim(),'hello');
    const both=run('arg','hello','--directory',join(root,'a'),'--all');
    assert.equal(both.status,0,both.stderr);assert.deepEqual(both.stdout.trim().split(/\r?\n/),['hello','hello']);
    const adhoc=run('run','file:pwd','-m','^b$');assert.equal(adhoc.status,0,adhoc.stderr);assert.ok(adhoc.stdout.trim().endsWith('/b')||adhoc.stdout.trim().endsWith('\\b'));
    const hard=run('hard');assert.notEqual(hard.status,0);assert.match(hard.stderr,/exit code 7/);assert.match(hard.stderr,/blocked/);
    await assert.rejects(stat(join(root,'a','blocked')));
    const soft=run('soft');assert.notEqual(soft.status,0);assert.match(soft.stderr,/exit code 8/);
    assert.equal((await stat(join(root,'b','continued'))).isDirectory(),true);
    const missing=run('missing');assert.notEqual(missing.status,0);assert.match(missing.stderr,/not defined/);
});

test('TypeScript demo delegates compilation and testing to native workspace commands',async t=>{
    const cli=fileURLToPath(new URL('../src/index.ts',import.meta.url));
    const demo=await mkdtemp(join(tmpdir(),'laoban-typescript-plan-'));t.after(()=>rm(demo,{recursive:true,force:true}));
    await cp(fileURLToPath(new URL('../../../demos/typescript/',import.meta.url)),demo,{recursive:true,filter:source=>!['node_modules','dist','.git'].includes(basename(source))});
    for(const select of [[],['-m','^@demo/hello$']]){
        const plan=(...args)=>{
            const r=spawnSync(process.execPath,[...sourcePreload,cli,'check','--directory',demo,...select,...args,'--dry-run','--json'],{encoding:'utf8'});
            assert.equal(r.status,0,r.stderr);return JSON.parse(r.stdout);
        };
        const p=plan();assert.deepEqual(p,plan('--make'));
        const prep=p.nodes.filter(n=>n.target.scope==='module');
        assert.equal(prep.length,select.length?1:3);
        assert.ok(prep.every(n=>n.action.command==='rmFile(.node-test-state.json)'&&n.action.status===false));
        const native=p.nodes.filter(n=>n.target.scope==='workspace');
        assert.deepEqual(p.options,{mode:'make',clean:false});
        assert.deepEqual(native.map(n=>[n.target.scope,n.target.module,n.action.command]),[
            ['workspace',null,select.length?'pnpm --filter "./modules/hello" --fail-if-no-match -r run build':'pnpm -r run build'],['workspace',null,select.length?'pnpm --filter "./modules/hello" --fail-if-no-match -r --if-present run test --test-rerun-failures=".node-test-state.json"':'pnpm -r --if-present run test --test-rerun-failures=".node-test-state.json"']
        ]);
        assert.equal(p.generations.length,3);
        assert.equal(p.edges.length,prep.length*2);
        for(const n of prep){assert.ok(p.edges.some(e=>e.from===n.id&&e.to===native[0].id));assert.ok(p.edges.some(e=>e.from===native[1].id&&e.to===n.id));}
        assert.ok(native.every(n=>n.action.directory.replaceAll('\\','/').replace(/\/$/,'')===demo.replaceAll('\\','/').replace(/\/$/,'')));
        const built=plan('--build');assert.deepEqual(built.options,{mode:'build',clean:false});
        assert.deepEqual(built.nodes,p.nodes);
    }
    // Establish a real Git baseline in the copied demo and add an independent
    // module. Only that changed module should run either native command.
    await mkdir(join(demo,'modules','independent'),{recursive:true});
    await writeFile(join(demo,'modules','independent','module.laoban.yaml'),'name: independent\nlanguage: typescript\n');
    const git=(...args)=>execFileSync('git',['-C',demo,...args],{stdio:'pipe'});
    git('init','-q');git('config','user.name','Fixture');git('config','user.email','fixture@example.invalid');git('config','commit.gpgsign','false');
    git('add','.');git('commit','-qm','initial');
    await writeFile(join(demo,'modules','independent','changed.txt'),'dirty');
    const inspect=(...args)=>{
        const r=spawnSync(process.execPath,[...sourcePreload,cli,'check','--directory',demo,...args,'--dry-run','--json'],{encoding:'utf8'});
        assert.equal(r.status,0,r.stderr);return JSON.parse(r.stdout);
    };
    assert.deepEqual(inspect().nodes.filter(n=>n.target.scope==='workspace').map(n=>n.action.command),[
        'pnpm --filter "./modules/independent" --fail-if-no-match -r run build',
        'pnpm --filter "./modules/independent" --fail-if-no-match -r --if-present run test --test-rerun-failures=".node-test-state.json"'
    ]);
    assert.equal(inspect('-m','^@demo/hello$').nodes.length,0);
    // domain depends on utilities; hello consumes both. Updating domain must
    // select domain + hello, not utilities or the independent module.
    git('add','.');git('commit','-qm','independent changed');
    await writeFile(join(demo,'modules','domain','changed.txt'),'dirty');
    const affected=inspect();
    assert.deepEqual(affected.impact,{changed:['@demo/domain'],affected:['@demo/domain','@demo/hello'],reason:'working-tree'});
    const filter='pnpm --filter "./modules/domain" --filter "./modules/hello" --fail-if-no-match';
    assert.deepEqual(affected.nodes.filter(n=>n.target.scope==='workspace').map(n=>n.action.command),[filter+' -r run build',filter+' -r --if-present run test --test-rerun-failures=".node-test-state.json"']);
    assert.deepEqual(inspect('-m','^@demo/hello$').nodes.filter(n=>n.target.scope==='workspace').map(n=>n.action.command),[
        'pnpm --filter "./modules/hello" --fail-if-no-match -r run build',
        'pnpm --filter "./modules/hello" --fail-if-no-match -r --if-present run test --test-rerun-failures=".node-test-state.json"'
    ]);
    assert.equal(inspect('-m','^@demo/utilities$').nodes.length,0);
    assert.deepEqual(inspect('--build').nodes.filter(n=>n.target.scope==='workspace').map(n=>n.action.command),['pnpm -r run build','pnpm -r --if-present run test --test-rerun-failures=".node-test-state.json"']);
    // A narrowed selection for a directory containing a glob or shell
    // metacharacter must fail, not widen the native command.
    const unsafe=join(demo,'modules','bad&name');
    await mkdir(unsafe);await writeFile(join(unsafe,'module.laoban.yaml'),'name: unsafe\nlanguage: typescript\n');
    const bad=spawnSync(process.execPath,[...sourcePreload,cli,'check','--directory',demo,'--build','-m','^unsafe$','--dry-run'],{encoding:'utf8'});
    assert.notEqual(bad.status,0);assert.match(bad.stderr,/required pattern/);
});
