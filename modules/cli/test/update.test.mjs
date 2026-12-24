import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,rm,access} from 'node:fs/promises';
import {join,dirname} from 'node:path';
import {tmpdir} from 'node:os';
import {spawnSync} from 'node:child_process';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
const require=createRequire(import.meta.url);
const {parse}=require('yaml');
const readVersion=async root=>parse(await readFile(join(root,'.laoban/version.yaml'),'utf8'));
const state=(version,alpha=0,beta=0,rc=0)=>({version,alpha,beta,rc});
const cli=fileURLToPath(new URL('../src/index.ts',import.meta.url));
const tsconfig=fileURLToPath(new URL('../../../tsconfig.json',import.meta.url));
const run=(cwd,...args)=>spawnSync(process.execPath,['--conditions=development',require.resolve('ts-node/dist/bin.js'),'--transpile-only','--project',tsconfig,cli,'update',...args],{cwd,encoding:'utf8',timeout:60000});
const json=r=>{assert.equal(r.status,0,r.stderr);return JSON.parse(r.stdout);};
async function fixture(t){
    const root=await mkdtemp(join(tmpdir(),'laoban-update-cli-'));t.after(()=>rm(root,{recursive:true,force:true}));
    const write=async(name,data)=>{const p=join(root,name);await mkdir(dirname(p),{recursive:true});await writeFile(p,typeof data==='string'?data:JSON.stringify(data));};
    await write('.laoban/laoban.yaml',{name:'example',templates:{base:'templates/base.yaml'}});
    await write('.laoban/components.yaml',{});
    await write('.laoban/templates/base.yaml',{language:'typescript',files:[{file:'managed',target:'managed.txt',template:'dollarsBrace'},{file:'keep',target:'keep.txt',ownership:'create-if-missing'}],initialise:{whenMissing:'src/index.ts',files:[{file:'starter',target:'src/index.ts',template:'dollarsBrace'}]}});
    await write('.laoban/templates/managed','module: ${moduleName}\n');await write('.laoban/templates/keep','keep');
    await write('.laoban/templates/starter','export const name = ${moduleName|json};\n');
    for(const name of ['a','b'])await write(name+'/module.laoban.yaml',{name,template:'base'});
    await write('legacy/module.laoban.yaml',{name:'legacy',language:'typescript'});
    return {root,write};
}
test('update dry run, current module, selectors, preservation, initialisation and idempotence',async t=>{
    const {root,write}=await fixture(t);
    await write('a/keep.txt','user');await write('a/managed.txt','old');
    const preview=json(run(join(root,'a'),'--dry-run','--json'));
    assert.equal(preview.dryRun,true);assert.deepEqual(preview.modules.map(m=>m.name),['a']);
    assert.deepEqual(preview.modules[0].files.map(f=>f.action),['replace','preserve','create']);
    assert.equal(await readFile(join(root,'a','managed.txt'),'utf8'),'old');await assert.rejects(access(join(root,'a','src')));
    const actual=json(run(join(root,'a'),'--json'));
    assert.equal(actual.dryRun,false);assert.deepEqual(actual.modules[0].files,preview.modules[0].files);
    assert.equal(await readFile(join(root,'a','managed.txt'),'utf8'),'module: a\n');
    assert.equal(await readFile(join(root,'a','keep.txt'),'utf8'),'user');
    assert.equal(await readFile(join(root,'a','src','index.ts'),'utf8'),'export const name = "a";\n');
    await assert.rejects(access(join(root,'b','managed.txt')));
    const repeated=json(run(root,'--module','^a$','--json'));
    assert.deepEqual(repeated.modules[0].files.map(f=>f.action),['unchanged','preserve','skip-initialised']);
    const all=json(run(join(root,'a'),'--all','--json'));
    assert.deepEqual(all.modules.map(m=>[m.name,m.template]),[['a','base'],['b','base'],['legacy',null]]);
    assert.equal(await readFile(join(root,'b','managed.txt'),'utf8'),'module: b\n');
});
test('late preflight conflict prevents writes in earlier selected module; dry run fails identically',async t=>{
    const {root}=await fixture(t);await mkdir(join(root,'b','managed.txt'));
    for(const options of [[],['--dry-run']]){
        const r=run(root,'--json',...options);assert.notEqual(r.status,0);assert.equal(r.stdout,'');
        assert.match(r.stderr,/ordinary file/);await assert.rejects(access(join(root,'a','managed.txt')));
    }
});

test('folder templates own nested and newly added files, module catalogue overrides, and leave authored source alone',async t=>{
    const {root,write}=await fixture(t);
    await write('.laoban/laoban.yaml',{name:'example',templates:'folders'});
    await write('.laoban/folders/base/template.yaml',{language:'typescript',files:[{file:'package.json',parse:'json'}]});
    await write('.laoban/folders/base/package.json',{private:true});
    await write('.laoban/folders/base/nested/managed.txt','default');
    await write('.laoban/alternate/base/template.yaml',{language:'typescript'});
    await write('.laoban/alternate/base/nested/managed.txt','override');
    await write('b/module.laoban.yaml',{name:'b',template:'base',templates:'.laoban/alternate'});
    await write('a/src/index.ts','authored source');
    const preview=json(run(root,'--dry-run','--json'));
    assert.equal(preview.modules.find(m=>m.name==='a').files.length,2);
    assert.equal(preview.modules.find(m=>m.name==='b').files.length,1);
    await assert.rejects(access(join(root,'a','nested')));
    json(run(root,'--json'));
    assert.equal(await readFile(join(root,'a','nested','managed.txt'),'utf8'),'default');
    assert.equal(await readFile(join(root,'b','nested','managed.txt'),'utf8'),'override');
    assert.equal(JSON.parse(await readFile(join(root,'a','package.json'),'utf8')).name,'a');
    assert.equal(await readFile(join(root,'a','src','index.ts'),'utf8'),'authored source');
    await assert.rejects(access(join(root,'a','template.yaml')));
    await write('.laoban/folders/base/nested/new.txt','new managed file');
    await write('.laoban/folders/base/nested/managed.txt','changed');
    const subsequent=json(run(root,'--json'));
    assert.ok(subsequent.modules.find(m=>m.name==='a').files.some(f=>f.target==='nested/new.txt'&&f.action==='create'));
    assert.equal(await readFile(join(root,'a','nested','managed.txt'),'utf8'),'changed');
    assert.equal(await readFile(join(root,'b','nested','managed.txt'),'utf8'),'override');
    await write('b/module.laoban.yaml',{name:'b',template:'missing',templates:'.laoban/alternate'});
    assert.notEqual(run(root,'--json').status,0);
});

test('one release version drives root and modules; version preview, idempotence and graph separation',async t=>{
    const {root,write}=await fixture(t);
    await write('.laoban/laoban.yaml',{name:'example',template:'root',templates:{base:'templates/base.yaml',root:'templates/root.yaml'}});
    await write('.laoban/version.yaml',state('1.2.3'));
    await write('.laoban/templates/root.yaml',{language:'typescript',files:[{file:'root-package',target:'package.json',parse:'json',inject:[{from:'version',to:'version'}]}]});
    await write('.laoban/templates/root-package',{private:true});
    await write('.laoban/templates/managed','module: ${moduleName}\n');
    const before=json(run(root,'--minor','--dry-run','--json'));
    assert.deepEqual(before.version,{from:'1.2.3',to:'1.3.0'});
    assert.equal(before.modules.find(m=>m.directory==='.').template,'root');
    assert.deepEqual(await readVersion(root),state('1.2.3'));
    await assert.rejects(access(join(root,'package.json')));
    json(run(root,'--minor','--json'));
    assert.deepEqual(await readVersion(root),state('1.3.0'));
    const manifest=JSON.parse(await readFile(join(root,'package.json'),'utf8'));
    assert.equal(manifest.name,'example');assert.equal(manifest.private,true);assert.equal(manifest.version,'1.3.0');
    const moduleBefore=await readFile(join(root,'a/managed.txt'),'utf8');
    json(run(join(root,'a'),'--set-version','2.0.0-rc.1','--json'));
    assert.equal(JSON.parse(await readFile(join(root,'package.json'),'utf8')).version,'2.0.0-rc.1');
    assert.equal(await readFile(join(root,'a/managed.txt'),'utf8'),moduleBefore);
    const again=json(run(root,'--json'));
    assert.equal(again.modules.find(m=>m.directory==='.').files[0].action,'unchanged');
    for(const flags of [['--major','--minor'],['--set-version','not-version'],['--patch','--module','a']]){
        assert.notEqual(run(root,...flags).status,0);
        assert.deepEqual(await readVersion(root),state('2.0.0-rc.1',0,0,1));
    }
    await write('a/managed.txt','edited');
    await rm(join(root,'b/managed.txt'));await mkdir(join(root,'b/managed.txt'));
    assert.notEqual(run(root,'--major').status,0);
    assert.deepEqual(await readVersion(root),state('2.0.0-rc.1',0,0,1));
    assert.equal(await readFile(join(root,'a/managed.txt'),'utf8'),'edited');
    assert.equal(JSON.parse(await readFile(join(root,'package.json'),'utf8')).version,'2.0.0-rc.1');
});
test('unversioned workspaces can initialise version.yaml explicitly without changing module selection on ordinary updates',async t=>{
    const {root}=await fixture(t);
    json(run(root,'--set-version','0.1.0','--json'));
    assert.deepEqual(await readVersion(root),state('0.1.0'));
});

test('root template works with no graph modules and file version is the reserved variable',async t=>{
    const {root,write}=await fixture(t);
    for(const dir of ['a','b','legacy'])await rm(join(root,dir),{recursive:true,force:true});
    await write('.laoban/laoban.yaml',{name:'empty',template:'workspace',version:'not-authoritative',templates:{workspace:'templates/root.yaml'}});
    await write('.laoban/version.yaml',state('3.4.5'));
    await write('.laoban/templates/root.yaml',{language:'typescript',files:[{file:'release',template:'dollarsBrace'}]});
    await write('.laoban/templates/release','${project.name}: ${version}\n');
    const plan=json(run(root,'--json'));
    assert.deepEqual(plan.modules.map(m=>m.directory),['.']);
    assert.equal(await readFile(join(root,'release'),'utf8'),'empty: 3.4.5\n');
    const list=spawnSync(process.execPath,['--conditions=development',require.resolve('ts-node/dist/bin.js'),'--transpile-only','--project',tsconfig,cli,'admin','modules','--json'],{cwd:root,encoding:'utf8',timeout:60000});
    assert.equal(list.status,0,list.stderr);assert.deepEqual(JSON.parse(list.stdout).project.components,[]);
});

test('prerelease CLI retains all counters, exposes only version, and never writes on dry run or invalid combinations',async t=>{
    const {root,write}=await fixture(t);
    await write('.laoban/version.yaml',state('2.0.0-beta.2',5,2,0));
    await write('.laoban/templates/managed','${version}\n');
    const before=await readFile(join(root,'.laoban/version.yaml'),'utf8');
    const preview=json(run(root,'--alpha','--dry-run','--json'));
    assert.deepEqual(preview.version,{from:'2.0.0-beta.2',to:'2.0.0-alpha.6'});
    assert.equal(await readFile(join(root,'.laoban/version.yaml'),'utf8'),before);
    await assert.rejects(access(join(root,'a/managed.txt')));
    json(run(root,'--alpha','--json'));
    assert.deepEqual(await readVersion(root),state('2.0.0-alpha.6',6,2,0));
    assert.equal(await readFile(join(root,'a/managed.txt'),'utf8'),'2.0.0-alpha.6\n');
    const inspect=spawnSync(process.execPath,['--conditions=development',require.resolve('ts-node/dist/bin.js'),'--transpile-only','--project',tsconfig,cli,'admin','variables','--module','^a$','--full','--json'],{cwd:root,encoding:'utf8',timeout:60000});
    const vars=json(inspect).modules[0].variables;
    assert.equal(vars.version,'2.0.0-alpha.6');assert.equal(vars.project.version,undefined);
    for(const k of ['alpha','beta','rc','versionState','versionSnapshot'])assert.equal(vars[k],undefined);
    json(run(root,'--rc','--json'));
    assert.deepEqual(await readVersion(root),state('2.0.0-rc.1',6,2,1));
    json(run(root,'--set-version','2.0.0-beta.1','--json'));
    assert.deepEqual(await readVersion(root),state('2.0.0-beta.1',6,2,1));
    json(run(root,'--beta','--json'));
    assert.deepEqual(await readVersion(root),state('2.0.0-beta.3',6,3,1));
    for(const flags of [['--alpha','--beta'],['--release','--patch'],['--alpha','--set-version','2.0.0'],['--rc','--module','a']]){
        assert.notEqual(run(root,...flags).status,0);
        assert.deepEqual(await readVersion(root),state('2.0.0-beta.3',6,3,1));
    }
    json(run(root,'--release','--json'));
    assert.deepEqual(await readVersion(root),state('2.0.0',6,3,1));
    json(run(root,'--minor','--alpha','--json'));
    assert.deepEqual(await readVersion(root),state('2.1.0-alpha.1',1,0,0));
    json(run(root,'--patch','--json'));
    assert.deepEqual(await readVersion(root),state('2.1.1'));
    await write('.laoban/version.yaml','version: 2.1.1-alpha.4\nalpha: 0\nbeta: 0\nrc: 0\n');
    assert.notEqual(run(root,'--alpha').status,0);
    assert.equal(await readFile(join(root,'a/managed.txt'),'utf8'),'2.1.1\n');
});
