import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile, readdir} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {spawnSync} from 'node:child_process';
import {join} from 'node:path';
import {parse, root, read, planFor, reachable} from '../test-support/publication-fixture.mjs';

test('preparation checks the full workspace once, then prepares manifests; publication alone orders dependencies',async()=>{
    const plan=planFor('preparePublish','--build'),publish=planFor('publishPackages','--build');
    const build=plan.nodes.filter(n=>n.action.executor==='shell');
    assert.deepEqual(build.map(n=>n.action.command),['pnpm laoban update','pnpm install','pnpm laoban check --build']);
    const pub=publish.nodes.filter(n=>n.action.executor==='npm-publish'),prepare=plan.nodes.filter(n=>n.action.executor==='npm-prepare');assert.ok(pub.length>1);
    assert.equal(prepare.length,pub.length);
    const version=parse(await readFile(join(root,'.laoban','version.yaml'),'utf8')).version;
    assert.ok(prepare.every(n=>n.action.command===version&&reachable(plan,n.id,build[2].id)));
    const byName=new Map(pub.map(n=>[n.target.module,n]));
    assert.equal(publish.nodes.length,pub.length);
    for(const n of pub){
        assert.equal(n.action.command,'pnpm publish --ignore-scripts');
        assert.equal(n.action.status,true);assert.equal(n.action.stopOnError,true);
        const pkg=await read(join(n.action.directory,'package.json'));
        for(const [name,version] of Object.entries(pkg.dependencies??{}))if(version.startsWith('workspace:')){
            assert.ok(byName.has(name));assert.ok(reachable(publish,n.id,byName.get(name).id),pkg.name+' -> '+name);
        }
    }
    const cleanup=planFor('cleanupRelease','--build');
    assert.equal(cleanup.nodes.length,pub.length);
    assert.ok(cleanup.nodes.every(n=>n.action.executor==='file'&&n.action.command==='rmDir(dist)'));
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
