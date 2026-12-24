import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile, readdir} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';

const {parse}=createRequire(import.meta.url)('yaml');
const root=fileURLToPath(new URL('../../../',import.meta.url));
const cli=join(root,'modules','cli','src','index.ts');
const args=['--conditions=development',createRequire(import.meta.url).resolve('ts-node/dist/bin.js'),'--transpile-only','--project',join(root,'tsconfig.json'),cli];
const read=async path=>JSON.parse(await readFile(path,'utf8'));
test('publication manifests retain development exports but package only production entry points',async()=>{
    const master=await read(join(root,'package.json'));assert.equal(master.private,true);
    assert.equal(master.version,parse(await readFile(join(root,'.laoban','version.yaml'),'utf8')).version);
    const folders=[join(root,'modules','cli')];
    for(const group of ['capabilities','config','utils']){
        const base=join(root,'modules',group);
        for(const entry of await readdir(base,{withFileTypes:true}))if(entry.isDirectory())folders.push(join(base,entry.name));
    }
    const packages=await Promise.all(folders.map(d=>read(join(d,'package.json'))));
    const names=new Set(packages.map(p=>p.name));
    for(const pkg of packages){
        assert.equal(pkg.private,false,pkg.name);assert.equal(pkg.version,'0.0.0');
        assert.equal(pkg.publishConfig.access,'public');assert.equal(pkg.publishConfig.tag,'next');
        assert.equal(pkg.publishConfig.registry,'https://registry.npmjs.org/');
        assert.equal(pkg.publishConfig.directory,'dist');assert.equal(pkg.publishConfig.linkDirectory,false);
        for(const [key,entry] of Object.entries(pkg.exports)){
            assert.ok(entry.development.startsWith('./src/'));
            const {development,...production}=entry;
            assert.ok(production.default.startsWith('./dist/'));assert.ok(production.types.startsWith('./dist/'));
        }
        for(const [name,version] of Object.entries(pkg.dependencies??{}))if(version.startsWith('workspace:'))assert.ok(names.has(name),name);
        assert.ok(pkg.files.every(file=>file.startsWith('dist/')));
        if(pkg.name==='@laoban/init')assert.ok(pkg.files.includes('dist/demos'));
    }
});
test('real publication dry run builds once and orders all runtime dependencies before consumers',async()=>{
    const run=spawnSync(process.execPath,[...args,'publish','--dry-run','--json'],{cwd:root,encoding:'utf8',timeout:60000,env:{...process.env,NPM_TOKEN:'fixture-never-printed'}});
    assert.equal(run.status,0,run.stderr);assert.doesNotMatch(run.stdout+run.stderr,/fixture-never-printed/);
    const plan=JSON.parse(run.stdout),build=plan.nodes.filter(n=>n.action.executor==='shell'),pub=plan.nodes.filter(n=>n.action.executor==='npm-publish');
    assert.equal(build.length,1);assert.equal(build[0].action.command,'pnpm -r run build');assert.ok(pub.length>1);
    const prepare=plan.nodes.filter(n=>n.action.executor==='npm-prepare');assert.equal(prepare.length,pub.length);
    const version=parse(await readFile(join(root,'.laoban','version.yaml'),'utf8')).version;
    assert.ok(prepare.every(n=>n.action.command===version));
    const byName=new Map(pub.map(n=>[n.target.module,n]));
    const reachable=(from,to,seen=new Set())=>from===to||(!seen.has(from)&&!!seen.add(from)&&plan.edges.filter(e=>e.from===from).some(e=>reachable(e.to,to,seen)));
    for(const n of pub){
        assert.equal(n.action.command,'pnpm publish --ignore-scripts');
        assert.equal(n.action.status,true);assert.ok(reachable(n.id,build[0].id));
        assert.ok(reachable(n.id,prepare.find(p=>p.target.module===n.target.module).id));
        const pkg=await read(join(n.action.directory,'package.json'));
        for(const [name,version] of Object.entries(pkg.dependencies??{}))if(version.startsWith('workspace:')){
            assert.ok(byName.has(name));assert.ok(reachable(n.id,byName.get(name).id),pkg.name+' -> '+name);
        }
    }
});

test('native pnpm pack consumes the prepared release manifest, not the development version',async t=>{
    const {mkdtemp,mkdir,writeFile,rm}=await import('node:fs/promises');
    const {tmpdir}=await import('node:os');
    const {gunzipSync}=await import('node:zlib');
    const dir=await mkdtemp(join(tmpdir(),'laoban-release-pack-'));t.after(()=>rm(dir,{recursive:true,force:true}));
    await mkdir(join(dir,'dist'));
    const src={name:'laoban-publication-fixture',version:'0.0.0',main:'dist/index.js',files:['dist/**/*.js'],publishConfig:{directory:'dist',linkDirectory:false}};
    await writeFile(join(dir,'package.json'),JSON.stringify(src));
    await writeFile(join(dir,'dist/index.js'),'module.exports=42;');
    const prep=spawnSync(process.execPath,['--conditions=development','--require',createRequire(import.meta.url).resolve('ts-node/register/transpile-only'),'-e',
        'require(process.argv[1]).npmPrepareExecutor({directory:process.cwd(),command:"1.2.3"},()=>{}).then(r=>{if(r.errors){console.error(r.errors);process.exitCode=1}})',
        join(root,'modules/capabilities/execution/src/publication.ts')],{cwd:dir,encoding:'utf8',env:{...process.env,TS_NODE_PROJECT:join(root,'tsconfig.json')}});
    assert.equal(prep.status,0,prep.stderr);
    const pack=spawnSync('pnpm',['pack','--pack-destination',process.platform==='win32'?'"'+dir+'"':dir],{cwd:dir,encoding:'utf8',shell:process.platform==='win32',timeout:60000});
    assert.equal(pack.status,0,pack.stderr+'\n'+pack.stdout);
    const bytes=gunzipSync(await readFile(join(dir,'laoban-publication-fixture-1.2.3.tgz')));
    const files=new Map();
    for(let offset=0;offset+512<=bytes.length;){
        const h=bytes.subarray(offset,offset+512),name=h.subarray(0,100).toString().split('\0')[0];
        if(!name)break;
        const size=parseInt(h.subarray(124,136).toString().replace(/\0.*$/,'').trim(),8);
        files.set(name,bytes.subarray(offset+512,offset+512+size));offset+=512+Math.ceil(size/512)*512;
    }
    const packaged=JSON.parse(files.get('package/package.json').toString());
    assert.equal(packaged.version,'1.2.3');assert.equal(packaged.main,'./index.js');
    assert.ok(files.has('package/index.js'));assert.equal(JSON.parse(await readFile(join(dir,'package.json'),'utf8')).version,'0.0.0');
});
