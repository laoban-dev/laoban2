import * as nodePaths from 'node:path';
const testPaths={...nodePaths,windowsIsAbsolute:nodePaths.win32.isAbsolute};
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,readdir,rm,symlink} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,dirname} from 'node:path';
import {createRequire} from 'node:module';
import {runCli} from '../test-support/cli-fixture.mjs';
const require=createRequire(import.meta.url);
const {decodeDocument,standardFileFormats}=require('@laoban/config-discovery');
const {valueOrThrow}=require('@laoban/errors');
const formats=standardFileFormats(require('@laoban/yaml-format').yamlFileFormat);
const readDocument=async(root,path)=>valueOrThrow(decodeDocument(testPaths,path,await readFile(join(root,path)),formats));
async function snapshot(root){
    const files={};
    async function walk(dir){
        for(const e of await readdir(join(root,dir),{withFileTypes:true})){
            const path=dir?dir+'/'+e.name:e.name;
            if(e.isDirectory()){files[path]='directory';await walk(path);}
            else if(e.isFile())files[path]=(await readFile(join(root,path))).toString('base64');
            else files[path]=e.isSymbolicLink()?'link':'other';
        }
    }
    await walk('');return files;
}
async function fixture(t){
    const root=await mkdtemp(join(tmpdir(),'laoban-convert-'));t.after(()=>rm(root,{recursive:true,force:true}));
    const put=async(path,data)=>{
        const target=join(root,path);await mkdir(dirname(target),{recursive:true});
        await writeFile(target,typeof data==='string'?data:JSON.stringify(data));
    };
    await put('laoban.json',{name:'example',templates:{node:'templates/node'},scripts:{myScript:{}}});
    await put('templates/node/.template.json',{files:[]});
    const module=(dir,extra={})=>put(dir+'/package.details.json',{name:dir,template:'node',...extra});
    const run=(args=[],overrides={},registry)=>runCli(root,['admin','migration','convert',...args],overrides,registry);
    return {root,put,module,run};
}

test('dry run and real conversion of modules plus prerelease version; arbitrary guards promoted and legacy files untouched',async t=>{
    const f=await fixture(t);
    const metadata={name:'@test/a',template:'node',description:'日本語',links:['b'],devLinks:['c'],peerLinks:['d'],
        packageJson:{dependencies:{external:'^1.0.0'},scripts:{test:'node test'}},custom:{list:[1,false,null]},guards:{publish:false,compile:true,test:false,arbitrary:'condition',extra:17}};
    await f.put('a/package.details.json',metadata);
    await f.module('b',{guards:{other:true},language:'typescript'});
    await f.put('version.txt','2.3.4-beta.5\r\n');
    await f.put('node_modules/skip/package.details.json',{name:'skip',template:'node'});
    await f.put('nested/.git/config','nested');
    await f.put('nested/package.details.json',{name:'nested',template:'node'});
    const before=await snapshot(f.root);
    const preview=await f.run(['--dry-run','--json','-d',join(f.root,'a')]);assert.equal(preview.status,0,preview.stderr);
    const plan=JSON.parse(preview.stdout);
    assert.deepEqual(plan.modules,{create:2,unchanged:0});assert.deepEqual(plan.version,{create:1,unchanged:0});
    assert.deepEqual(await snapshot(f.root),before);
    const apply=await f.run(['--json']);assert.equal(apply.status,0,apply.stderr);
    assert.deepEqual(JSON.parse(apply.stdout),{...plan,dryRun:false});
    const {guards,...rest}=metadata;
    assert.deepEqual(await readDocument(f.root,'a/module.laoban.yaml'),{...rest,...guards});
    assert.deepEqual(await readDocument(f.root,'b/module.laoban.yaml'),{name:'b',template:'node',language:'typescript',other:true});
    assert.deepEqual(await readDocument(f.root,'.laoban/version.yaml'),{version:'2.3.4-beta.5',alpha:0,beta:5,rc:0});
    const after=await snapshot(f.root);
    assert.deepEqual(Object.fromEntries(Object.keys(before).map(k=>[k,after[k]])),before);
    assert.deepEqual(Object.keys(after).filter(k=>!(k in before)).sort(),['.laoban','.laoban/version.yaml','a/module.laoban.yaml','b/module.laoban.yaml']);
    const status=await runCli(f.root,['admin','migration','status','--json']);assert.equal(status.status,0,status.stderr);
    const s=JSON.parse(status.stdout);assert.equal(s.summary.modules.both,2);assert.equal(s.version.state,'both');assert.equal(s.project.current.state,'missing');
    const again=await f.run(['--json']);assert.equal(again.status,0,again.stderr);assert.deepEqual(JSON.parse(again.stdout).modules,{create:0,unchanged:2});
    assert.deepEqual(JSON.parse(again.stdout).version,{create:0,unchanged:1});assert.deepEqual(await snapshot(f.root),after);
});

test('equivalent hand-formatted V2 modules and same-version higher counters stay byte-for-byte unchanged; new-only modules are ignored',async t=>{
    const f=await fixture(t);await f.module('a',{guards:{enabled:true},enabled:true});await f.module('b');
    await f.put('a/module.laoban.yaml','enabled: true\n# preserve formatting\ntemplate: node\nname: a\n');
    await f.put('only/module.laoban.yaml','name: only\ntemplate: node\n');
    await f.put('version.txt','1.2.3-alpha.4');
    await f.put('.laoban/version.yaml','version: 1.2.3-alpha.4\nalpha: 8\nbeta: 2\nrc: 1\n');
    const before=await snapshot(f.root);
    const r=await f.run(['--json']);assert.equal(r.status,0,r.stderr);
    const p=JSON.parse(r.stdout);assert.deepEqual(p.modules,{create:1,unchanged:1});assert.deepEqual(p.version,{create:0,unchanged:1});
    const after=await snapshot(f.root);assert.deepEqual(Object.fromEntries(Object.keys(before).map(k=>[k,after[k]])),before);
});

test('all validation and conflict failures preflight the whole conversion without writing anything',async t=>{
    for(const [label,setup,expected] of [
        ['changed current',async f=>{await f.module('b');await f.put('b/module.laoban.yaml',{name:'b',template:'node',custom:'edited'});},/Existing module differs/],
        ['guard conflict',async f=>f.module('b',{feature:true,guards:{feature:false}}),/guard conflicts with module field feature/],
        ['invalid promoted field',async f=>f.module('b',{guards:{links:false}}),/links/],
        ['invalid legacy',async f=>f.put('b/package.details.json','{'),/invalid module/],
        ['duplicate names',async f=>f.module('b',{name:'a'}),/Duplicate module name/],
        ['cross-side duplicate',async f=>f.put('b/module.laoban.yaml',{name:'a',template:'node'}),/Duplicate module name/],
        ['version conflict',async f=>{await f.put('version.txt','1.0.0');await f.put('.laoban/version.yaml',{version:'2.0.0',alpha:0,beta:0,rc:0});},/conflicting version/],
        ['invalid version',async f=>f.put('version.txt','not a version'),/Invalid or conflicting version/],
        ['target directory',async f=>{await f.module('b');await mkdir(join(f.root,'b/module.laoban.yaml'));},/invalid module/],
        ['alias target',async f=>{await f.module('b');await f.put('b/MODULE.LAOBAN.YAML',{name:'b'});},/Ambiguous path spelling/],
    ]){
        await t.test(label,async t=>{
            const f=await fixture(t);await f.module('a');await setup(f);
            const before=await snapshot(f.root);
            for(const args of [[],['--dry-run']]){
                const result=await f.run(args);assert.notEqual(result.status,0);assert.match(result.stderr,expected);
                assert.deepEqual(await snapshot(f.root),before);
            }
        });
    }
});

test('missing version is not invented; dryRun alias and no legacy root',async t=>{
    const f=await fixture(t);await f.module('a');
    const preview=await f.run(['--dryRun','--full']);assert.equal(preview.status,0,preview.stderr);assert.match(preview.stdout,/dry run/);assert.match(preview.stdout,/create a\/module.laoban.yaml/);
    const r=await f.run(['--json']);assert.equal(r.status,0,r.stderr);assert.deepEqual(JSON.parse(r.stdout).version,{create:0,unchanged:0});
    const after=await snapshot(f.root);assert.ok(!('.laoban' in after));
    await rm(join(f.root,'laoban.json'));await f.put('.laoban/laoban.yaml',{name:'example'});
    const before=await snapshot(f.root);const failed=await f.run();assert.notEqual(failed.status,0);assert.match(failed.stderr,/valid legacy laoban.json/);assert.deepEqual(await snapshot(f.root),before);
});

test('linked metadata directory and linked destination cannot escape project',async t=>{
    const f=await fixture(t);await f.module('a');await f.put('version.txt','1.2.3');
    const outside=await mkdtemp(join(tmpdir(),'laoban-convert-outside-'));t.after(()=>rm(outside,{recursive:true,force:true}));
    try{await symlink(outside,join(f.root,'.laoban'),'junction');}catch(e){if(['EPERM','EACCES','ENOSYS'].includes(e.code)){t.skip('symlinks unavailable');return;}throw e;}
    const before=await snapshot(f.root);let r=await f.run();assert.notEqual(r.status,0);assert.deepEqual(await snapshot(f.root),before);assert.deepEqual(await readdir(outside),[]);
    await rm(join(f.root,'.laoban'));await writeFile(join(outside,'target'),'outside');
    try{await symlink(join(outside,'target'),join(f.root,'a/module.laoban.yaml'),'file');}catch(e){if(['EPERM','EACCES','ENOSYS'].includes(e.code))return;throw e;}
    r=await f.run();assert.notEqual(r.status,0);assert.equal(await readFile(join(outside,'target'),'utf8'),'outside');
});

test('conversion uses injected JSON parsing and YAML serialization, never hard-codes a codec',async t=>{
    const f=await fixture(t);await f.module('a');await f.put('version.txt','1.2.3');
    const calls=[];
    const registry=new Map([...formats].map(([name,codec])=>[name,{
        parse:(path,bytes)=>{calls.push(['parse',name,path]);return codec.parse(path,bytes);},
        serialise:(doc,options)=>{calls.push(['serialise',name,Object.keys(doc)]);return codec.serialise(doc,options);}
    }]));
    const result=await f.run(['--json'],{},registry);assert.equal(result.status,0,result.stderr);
    assert.ok(calls.some(c=>c[0]==='parse'&&c[1]==='json'&&c[2].endsWith('package.details.json')));
    assert.ok(calls.some(c=>c[0]==='serialise'&&c[1]==='yaml'&&c[2].includes('template')));
    assert.ok(calls.some(c=>c[0]==='serialise'&&c[1]==='yaml'&&c[2].includes('version')));
});

test('source or target changed after planning aborts before any write; exclusive native creation cannot overwrite',async t=>{
    const f=await fixture(t);await f.module('a');await f.module('b');
    const {localMigrationAccess}=require('@laoban/node-generation');
    const {inspectLocalPath,readLocalBinaryFile,readLocalDirectoryEntries}=require('@laoban/filesystem-local');
    const native=localMigrationAccess(f.root,inspectLocalPath,readLocalBinaryFile,readLocalDirectoryEntries);
    let observations=0,writes=0;
    const r=await f.run([],{migrationAccess:()=>({
        observe:async(directory,target)=>{
            if(++observations===5)await f.put('a/package.details.json',{name:'a',template:'node',description:'concurrent edit'});
            return native.observe(directory,target);
        },
        create:async(...args)=>{writes++;await native.create(...args);}
    })});
    assert.notEqual(r.status,0);assert.match(r.stderr,/changed/);assert.equal(writes,0);
    await f.put('a/module.laoban.yaml','name: existing\n');
    await assert.rejects(native.create('a','module.laoban.yaml',new TextEncoder().encode('name: overwrite')),/changed/);
    assert.equal(await readFile(join(f.root,'a/module.laoban.yaml'),'utf8'),'name: existing\n');
    assert.throws(()=>native.create('a','package.details.json',new Uint8Array()),/Not a migration metadata path/);
    assert.throws(()=>native.create('a','package.json',new Uint8Array()),/Not a migration metadata path/);
});

test('clipboard tees summary, full and JSON previews exactly once, without writing migration files',async t=>{
    const f=await fixture(t);await f.module('a',{description:'日本語 🧪'});await f.module('b');await f.put('version.txt','2.0.1');
    const before=await snapshot(f.root),calls=[],copyToClipboard=async text=>{calls.push(text);};
    for(const options of [[],['--full'],['--json'],['--full','--json']]){
        const args=['-d',f.root,'--dry-run',...options];
        const plain=await f.run(args,{copyToClipboard});assert.equal(plain.status,0,plain.stderr);
        const count=calls.length;
        const clipped=await f.run([...args,'--clip'],{copyToClipboard});assert.equal(clipped.status,0,clipped.stderr);
        assert.equal(clipped.stdout,plain.stdout);assert.equal(clipped.stderr,plain.stderr);
        assert.equal(calls.length,count+1);assert.equal(calls.at(-1),plain.stdout);
        if(options.includes('--json'))assert.deepEqual(JSON.parse(clipped.stdout),JSON.parse(plain.stdout));
        assert.deepEqual(await snapshot(f.root),before);
    }
    assert.equal(calls.length,4);
});

test('clipboard errors preserve the complete preview; unsuccessful conversion never copies',async t=>{
    const f=await fixture(t);await f.module('a');const args=['--dry-run','--full'];
    const before=await snapshot(f.root),plain=await f.run(args);assert.equal(plain.status,0,plain.stderr);
    const unavailable=await f.run([...args,'--clip'],{copyToClipboard:undefined});
    assert.notEqual(unavailable.status,0);assert.match(unavailable.stderr,/Clipboard output is unavailable/);assert.equal(unavailable.stdout,plain.stdout);
    let attempts=0;
    const failure=await f.run([...args,'--clip'],{copyToClipboard:async()=>{attempts++;throw Error('clipboard busy');}});
    assert.notEqual(failure.status,0);assert.match(failure.stderr,/Copy stdout to clipboard.*clipboard busy/);assert.equal(failure.stdout,plain.stdout);assert.equal(attempts,1);
    assert.deepEqual(await snapshot(f.root),before);
    await f.put('a/module.laoban.yaml',{name:'a',template:'node',custom:'edited'});
    const invalid=await f.run(['--clip'],{copyToClipboard:async()=>{attempts++;}});
    assert.notEqual(invalid.status,0);assert.equal(invalid.stdout,'');assert.equal(attempts,1);
});

test('real conversion reports actual creations and clipboard receives the same complete report after writing',async t=>{
    const f=await fixture(t);await f.module('a');await f.put('version.txt','1.0.0');
    const copied=[];
    const r=await f.run(['--json','--clip'],{copyToClipboard:async text=>{
        assert.equal((await readDocument(f.root,'a/module.laoban.yaml')).name,'a');
        assert.equal((await readDocument(f.root,'.laoban/version.yaml')).version,'1.0.0');
        copied.push(text);
    }});
    assert.equal(r.status,0,r.stderr);assert.deepEqual(copied,[r.stdout]);
    const result=JSON.parse(r.stdout);assert.deepEqual(result.modules,{create:1,unchanged:0});assert.deepEqual(result.version,{create:1,unchanged:0});
    const before=await snapshot(f.root);
    const plain=await f.run(['--full']);assert.equal(plain.status,0,plain.stderr);
    const repeated=await f.run(['--full','--clip'],{copyToClipboard:async text=>{copied.push(text);}});
    assert.equal(repeated.status,0,repeated.stderr);assert.equal(repeated.stdout,plain.stdout);assert.equal(copied.at(-1),plain.stdout);
    assert.deepEqual(await snapshot(f.root),before);
});
