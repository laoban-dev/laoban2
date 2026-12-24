import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile, readdir} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';

const root=fileURLToPath(new URL('../../../',import.meta.url));
const cli=join(root,'modules','cli','src','index.ts');
const args=['--conditions=development',createRequire(import.meta.url).resolve('ts-node/dist/bin.js'),'--transpile-only','--project',join(root,'tsconfig.json'),cli];
const read=async path=>JSON.parse(await readFile(path,'utf8'));
test('publication manifests retain development exports but package only production entry points',async()=>{
    const master=await read(join(root,'package.json'));assert.equal(master.private,true);
    const folders=[join(root,'modules','cli')];
    for(const group of ['capabilities','config','utils']){
        const base=join(root,'modules',group);
        for(const entry of await readdir(base,{withFileTypes:true}))if(entry.isDirectory())folders.push(join(base,entry.name));
    }
    const packages=await Promise.all(folders.map(d=>read(join(d,'package.json'))));
    const names=new Set(packages.map(p=>p.name));
    for(const pkg of packages){
        assert.equal(pkg.private,false,pkg.name);assert.equal(pkg.version,master.version);
        assert.equal(pkg.publishConfig.access,'public');assert.equal(pkg.publishConfig.tag,'next');
        assert.equal(pkg.publishConfig.registry,'https://registry.npmjs.org/');
        assert.deepEqual(Object.keys(pkg.exports),Object.keys(pkg.publishConfig.exports));
        for(const [key,entry] of Object.entries(pkg.exports)){
            assert.ok(entry.development.startsWith('./src/'));
            const {development,...production}=entry;
            assert.deepEqual(pkg.publishConfig.exports[key],production);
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
    const byName=new Map(pub.map(n=>[n.target.module,n]));
    const reachable=(from,to,seen=new Set())=>from===to||(!seen.has(from)&&!!seen.add(from)&&plan.edges.filter(e=>e.from===from).some(e=>reachable(e.to,to,seen)));
    for(const n of pub){
        assert.equal(n.action.command,'pnpm publish --ignore-scripts');
        assert.equal(n.action.status,true);assert.ok(reachable(n.id,build[0].id));
        const pkg=await read(join(n.action.directory,'package.json'));
        for(const [name,version] of Object.entries(pkg.dependencies??{}))if(version.startsWith('workspace:')){
            assert.ok(byName.has(name));assert.ok(reachable(n.id,byName.get(name).id),pkg.name+' -> '+name);
        }
    }
});
