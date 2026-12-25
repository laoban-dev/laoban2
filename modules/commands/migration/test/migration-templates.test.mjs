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
async function fixture(t,templates={node:'templates/node'}){
    const root=await mkdtemp(join(tmpdir(),'laoban-template-migration-'));
    t.after(()=>rm(root,{recursive:true,force:true}));
    const put=async(path,data)=>{const p=join(root,path);await mkdir(dirname(p),{recursive:true});await writeFile(p,typeof data==='string'||Buffer.isBuffer(data)?data:JSON.stringify(data));};
    const read=path=>readFile(join(root,path));
    const doc=async path=>valueOrThrow(decodeDocument(testPaths,path,await read(path),standardFileFormats(require('@laoban/yaml-format').yamlFileFormat)));
    const run=(args=[],overrides={})=>runCli(root,['admin','migration','templates',...args],overrides);
    await put('laoban.json',{name:'example',templates});
    return {root,put,read,doc,run};
}
const success=async promise=>{const r=await promise;assert.equal(r.status,0,r.stderr);return r;};
const absent=async(f,path)=>assert.rejects(access(join(f.root,path)));
test('dry-run, clipboard tee, real conversion, rerun, filesystem status and real V2 generation with packageJson and links',async t=>{
    const f=await fixture(t);
    const old={files:[
        {file:'package.json',templated:'${}',postProcess:'packageJson(@laoban@/templates/javascript/package.json)'},
        {file:'seed.txt',target:'src/seed.txt',sample:true},
        {file:'.env',target:'.env'},
        {file:'logo.bin'}
    ]};
    await f.put('templates/node/.template.json',old);
    const pkg={description:'${packageDetails.description}',dependencies:{external:'${properties.external.version}'},scripts:{test:'custom test'},files:['more']};
    await f.put('templates/node/package.json',pkg);
    await f.put('templates/node/seed.txt','sample');
    await f.put('templates/node/.env','SECRET=not-in-report');
    await f.put('templates/node/logo.bin',Buffer.from([0,255,1,254]));
    await f.put('a/package.details.json',{name:'a',template:'node',description:'A "quoted" description',links:['b'],packageJson:{dependencies:{added:'2.0.0'},scripts:{custom:'run'},private:true}});
    await f.put('b/package.details.json',{name:'b',template:'node'});
    await f.put('version.txt','1.2.3');
    let copied;
    const preview=await success(f.run(['--dry-run','--full','--clip','--json','-d',join(f.root,'a')],{copyToClipboard:async s=>{copied=s;}}));
    assert.equal(copied,preview.stdout);assert.doesNotMatch(preview.stdout,/SECRET/);
    const plan=JSON.parse(preview.stdout);assert.deepEqual(plan.templates,['node']);assert.ok(plan.files.every(p=>p.action==='create'));
    await absent(f,'.laoban');
    const actual=JSON.parse((await success(f.run(['--json']))).stdout);
    assert.deepEqual(actual,{...plan,dryRun:false});
    assert.deepEqual(await f.doc('templates/node/.template.json'),old);
    assert.deepEqual(await f.doc('templates/node/package.json'),pkg);
    assert.deepEqual(await f.read('.laoban/templates/node/logo.bin'),Buffer.from([0,255,1,254]));
    const again=JSON.parse((await success(f.run(['--json']))).stdout);assert.ok(again.files.every(p=>p.action==='unchanged'));
    const s=JSON.parse((await success(runCli(f.root,['admin','migration','status','--json']))).stdout);
    assert.equal(s.summary.templates.current,1);
    await success(runCli(f.root,['admin','migration','convert']));
    await f.put('.laoban/laoban.yaml',{name:'example',templates:'templates',properties:{license:'MIT',repository:'repo','external.version':'3.0.0',workspaceDependencyVersion:'1.2.3'}});
    await f.put('a/src/seed.txt','user edit');
    await success(runCli(f.root,['update']));
    const generated=await f.doc('a/package.json');
    assert.equal(generated.name,'a');assert.equal(generated.description,'A "quoted" description');
    assert.equal(generated.version,'1.2.3');assert.equal(generated.license,'MIT');assert.equal(generated.repository,'repo');
    assert.deepEqual(generated.dependencies,{b:'1.2.3',external:'3.0.0',added:'2.0.0'});
    assert.deepEqual(generated.scripts,{test:'custom test','test:watch':'npm run test -- --watch',custom:'run'});
    assert.deepEqual(generated.files,['dist/index.js','dist/index.d.ts','dist/src/','more']);assert.equal(generated.private,true);
    assert.equal((await f.read('a/src/seed.txt')).toString(),'user edit');assert.equal((await f.read('b/src/seed.txt')).toString(),'sample');
    assert.deepEqual(await f.read('a/logo.bin'),Buffer.from([0,255,1,254]));
    assert.equal((await f.doc('b/package.json')).name,'b');
});
test('registered parent retained; delete and structured merge flattened; retired checkEnv and diagnostics for empty directories',async t=>{
    const f=await fixture(t,{base:'templates/base',child:'templates/child',merged:'templates/merged'});
    await f.put('templates/base/.template.json',{files:{'base.txt':{},'data.json':{},obsolete:{}}});
    await f.put('templates/base/base.txt','base');await f.put('templates/base/data.json',{fromBase:true,arr:[1]});await f.put('templates/base/obsolete','old');
    await f.put('templates/child/.template.json',{parent:'../base',files:{'child.txt':{}}});await f.put('templates/child/child.txt','child');
    await f.put('templates/merged/.template.json',{parent:[{src:'../base',delete:['obsolete']}],files:{'data.json':{mergeWithParent:'json'},'.npmrc':{postProcess:'checkEnv(NPM_TOKEN)'},empty:{directory:{},sample:true}}});
    await f.put('templates/merged/data.json',{fromChild:true,arr:[2]});const npmrc='//registry.npmjs.org/:_authToken=${NPM_TOKEN}\r\n';await f.put('templates/merged/.npmrc',npmrc);
    const r=JSON.parse((await success(f.run(['--json']))).stdout);
    assert.ok(!r.warnings.some(x=>x.includes('checkEnv')));assert.ok(r.warnings.some(x=>x.includes('empty directory')));assert.ok(r.warnings.some(x=>x.includes('flattened')));
    assert.equal((await f.doc('.laoban/templates/child/template.yaml')).parent,'base');
    const merged=await f.doc('.laoban/templates/merged/template.yaml');
    assert.equal(merged.parent,undefined);assert.equal(merged.files.filter(x=>x.target==='data.json').length,2);
    await f.put('.laoban/laoban.yaml',{name:'example',templates:'templates'});
    await f.put('a/module.laoban.yaml',{name:'a',template:'merged'});await f.put('b/module.laoban.yaml',{name:'b',template:'child'});
    await success(runCli(f.root,['update']));
    assert.deepEqual(await f.doc('a/data.json'),{fromBase:true,fromChild:true,arr:[1,2]});
    assert.equal((await f.read('a/.npmrc')).toString(),npmrc);
    assert.equal((await f.read('.laoban/templates/merged/.npmrc')).toString(),npmrc);
    assert.equal((await f.read('templates/merged/.npmrc')).toString(),npmrc);
    await absent(f,'a/obsolete');assert.equal((await f.read('b/obsolete')).toString(),'old');assert.equal((await f.read('b/child.txt')).toString(),'child');
});
test('preflight rejects missing resources, unknown processors and conflicting existing files without partial writes',async t=>{
    for(const [label,setup,expected] of [
        ['missing',async f=>f.put('templates/b/.template.json',{files:{missing:{}}}),/Invalid or unresolved/],
        ['unsupported',async f=>f.put('templates/b/.template.json',{files:{'x.txt':{postProcess:'unknown()'}}}),/unsupported post-processor/],
        ['malformed checkEnv',async f=>f.put('templates/b/.template.json',{files:{'x.txt':{postProcess:'checkEnv(NPM_TOKEN)extra'}}}),/unsupported post-processor/],
        ['conflict',async f=>f.put('.laoban/templates/b/x.txt','edited'),/Existing template differs/],
        ['extra',async f=>f.put('.laoban/templates/b/extra','edited'),/Unexpected existing template entry/],
        ['traversal',async f=>f.put('templates/b/.template.json',{files:{'../escape':{file:'x.txt'}}}),/Unsafe portable/],
    ])await t.test(label,async t=>{
        const f=await fixture(t,{a:'templates/a',b:'templates/b'});
        for(const n of ['a','b']){await f.put('templates/'+n+'/.template.json',{files:{'x.txt':{}}});await f.put('templates/'+n+'/x.txt','original');}
        await setup(f);
        for(const args of [[],['--dry-run']]){const r=await f.run(args);assert.notEqual(r.status,0);assert.match(r.stderr,expected);await absent(f,'.laoban/templates/a');}
    });
});
test('source changed after preflight and linked destination fail before creation',async t=>{
    const f=await fixture(t);
    await f.put('templates/node/.template.json',{files:{'x.txt':{}}});
    await f.put('templates/node/x.txt','original');
    const {localMigrationAccess}=require('@laoban/node-generation');
    const {inspectLocalPath,readLocalBinaryFile,readLocalDirectoryEntries}=require('@laoban/filesystem-local');
    const native=localMigrationAccess(f.root,inspectLocalPath,readLocalBinaryFile,readLocalDirectoryEntries);
    let writes=0,observations=0;
    const r=await f.run([],{migrationAccess:()=>({
        observe:async(...args)=>{if(++observations===1)await f.put('templates/node/x.txt','changed');return native.observe(...args);},
        create:async(...args)=>{writes++;return native.create(...args);}
    })});
    assert.notEqual(r.status,0);assert.match(r.stderr,/source changed/);assert.equal(writes,0);await absent(f,'.laoban');
    const outside=await mkdtemp(join(tmpdir(),'laoban-template-outside-'));t.after(()=>rm(outside,{recursive:true,force:true}));
    await mkdir(join(f.root,'.laoban'));
    try{await symlink(outside,join(f.root,'.laoban/templates'),'junction');}catch(e){if(['EPERM','EACCES','ENOSYS'].includes(e.code)){t.skip('links unavailable');return;}throw e;}
    const linked=await f.run();assert.notEqual(linked.status,0);assert.deepEqual(await readdir(outside),[]);
});
test('bundled registrations inherited from legacy project config are converted offline',async t=>{
    const f=await fixture(t,{});
    await f.put('laoban.json',{name:'example',parents:['@laoban@/laoban.json/javascript.laoban.json','@laoban@/laoban.json/typescript.laoban.json','@laoban@/laoban.json/react.laoban.json']});
    const r=JSON.parse((await success(f.run(['--json']))).stdout);
    assert.ok(r.templates.length>=2);
    for(const name of r.templates)assert.ok((await f.doc('.laoban/templates/'+name+'/template.yaml')).files.length);
});

test('retired checkEnv produces no conversion or status diagnostics, including empty and multiple arguments',async t=>{
    const f=await fixture(t);
    const files={'.npmrc':{postProcess:'checkEnv(NPM_TOKEN)'},'other.txt':{postProcess:'checkEnv()'},'more.txt':{postProcess:'checkEnv(VAR_ONE,VAR_TWO)'}};
    await f.put('templates/node/.template.json',{files});
    await f.put('templates/node/.npmrc','//registry.npmjs.org/:_authToken=${NPM_TOKEN}\n');
    await f.put('templates/node/other.txt','unchanged');
    await f.put('templates/node/more.txt','unchanged too');
    const status=async()=>JSON.parse((await success(runCli(f.root,['admin','migration','status','--json']))).stdout);
    const before=await status();
    assert.deepEqual(before.diagnostics,[]);
    assert.deepEqual(before.templates.legacy[0].sources,Object.keys(files));
    const focused=await success(runCli(f.root,['admin','migration','status','--diagnostics']));
    assert.match(focused.stdout,/No migration diagnostics/);
    const plan=JSON.parse((await success(f.run(['--dry-run','--json']))).stdout);
    assert.deepEqual(plan.warnings,[]);
    await absent(f,'.laoban');
    const actual=JSON.parse((await success(f.run(['--json']))).stdout);
    assert.deepEqual(actual,{...plan,dryRun:false});
    for(const file of Object.keys(files))assert.deepEqual(await f.read('.laoban/templates/node/'+file),await f.read('templates/node/'+file));
    await f.put('.laoban/laoban.yaml',{name:'example',templates:'templates'});
    const after=await status();
    assert.ok(!after.diagnostics.some(d=>d.code==='unsupported-post-processor'));
    assert.ok(!after.diagnostics.some(d=>d.code==='unresolved-post-processor-input'));
    // Retirement does not bypass ordinary source validation or suppress unknown processors.
    await rm(join(f.root,'templates/node/.npmrc'));
    assert.ok((await status()).diagnostics.some(d=>d.code==='missing-template-source'));
    await f.put('templates/node/.template.json',{files:{...files,'more.txt':{postProcess:'checkEnvironment(VAR)'}}});
    assert.ok((await status()).diagnostics.some(d=>d.code==='unsupported-post-processor'));
});
