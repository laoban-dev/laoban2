import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,rm,access} from 'node:fs/promises';
import {join,dirname} from 'node:path';
import {tmpdir} from 'node:os';
import {spawnSync} from 'node:child_process';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
const require=createRequire(import.meta.url);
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
