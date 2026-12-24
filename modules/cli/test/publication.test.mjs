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
const planFor=(name,...extra)=>{
    const run=spawnSync(process.execPath,[...args,name,'--dry-run','--json',...extra],{cwd:root,encoding:'utf8',timeout:60000,env:{...process.env,NPM_TOKEN:'fixture-never-printed'}});
    assert.equal(run.status,0,run.stderr);assert.doesNotMatch(run.stdout+run.stderr,/fixture-never-printed/);
    return JSON.parse(run.stdout);
};
const reachable=(plan,from,to,seen=new Set())=>from===to||(!seen.has(from)&&!!seen.add(from)&&plan.edges.filter(e=>e.from===from).some(e=>reachable(plan,e.to,to,seen)));
test('release lifecycle validates before committing, pushes before publishing, tags before cleanup',()=>{
    const plan=planFor('publish'), commands=plan.nodes.map(n=>n.action.command);
    const version='v'+parseVersionForPlan(commands);
    assert.deepEqual(commands,[
        'git --git-dir=.git --work-tree=. symbolic-ref --quiet HEAD',
        'git fetch --tags origin',
        'git show-ref --verify --quiet refs/tags/'+version+' && echo Release tag already exists: '+version+' && exit 1 || exit 0',
        'pnpm laoban publishPackages --build --dry-run',
        'pnpm laoban cleanupRelease --build --dry-run',
        'pnpm laoban preparePublish --build',
        'git add -A',
        'git diff --cached --quiet || git commit -m "Release '+version.slice(1)+'"',
        'git push origin HEAD',
        'pnpm laoban publishPackages --build',
        'git tag -a '+version+' -m "Release '+version.slice(1)+'"',
        'git push origin refs/tags/'+version,
        'pnpm laoban cleanupRelease --build'
    ]);
    assert.ok(plan.nodes.every(n=>n.target.scope==='workspace'&&n.action.stopOnError));
    for(let i=1;i<plan.nodes.length;i++)assert.ok(reachable(plan,plan.nodes[i].id,plan.nodes[i-1].id));
});
function parseVersionForPlan(commands){return commands.find(c=>c.startsWith('git tag -a v')).split(' ')[3].slice(1);}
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

test('real local Git lifecycle: failed prepare or upload blocks tagging and cleanup; no-change retry succeeds',async t=>{
    const {mkdtemp,mkdir,writeFile,rm,copyFile,stat}=await import('node:fs/promises');
    const {tmpdir}=await import('node:os');
    const base=await mkdtemp(join(tmpdir(),'laoban-release-lifecycle-'));t.after(()=>rm(base,{recursive:true,force:true}));
    const dir=join(base,'source'),remote=join(base,'remote.git');
    await mkdir(join(dir,'.laoban','bundles'),{recursive:true});await mkdir(join(dir,'app'));
    const git=(...a)=>{const r=spawnSync('git',a,{cwd:dir,encoding:'utf8'});assert.equal(r.status,0,r.stderr);return r.stdout.trim();};
    git('init','--bare',remote);git('init','-b','main');git('config','user.email','release@example.invalid');git('config','user.name','Release Fixture');git('remote','add','origin',remote);
    await copyFile(join(root,'.laoban','bundles','common.yaml'),join(dir,'.laoban','bundles','common.yaml'));
    await writeFile(join(dir,'.laoban','laoban.yaml'),'name: fixture\nparents: [bundles/common]\nvariables:\n  releaseCli: node release-fixture.cjs\n');
    await writeFile(join(dir,'.laoban','version.yaml'),'version: "1.2.3"\nalpha: 0\nbeta: 0\nrc: 0\n');
    await writeFile(join(dir,'app','module.laoban.yaml'),'name: app\nlanguage: fixture\n');
    await writeFile(join(dir,'.gitignore'),'.laoban/sessions/\n.laoban/status/\n.laoban/profile/\n.log\ntrace.txt\ndist/\n');
    await writeFile(join(dir,'release-fixture.cjs'),`const fs=require('node:fs');const name=process.argv[2];
if(process.argv.includes('--dry-run'))process.exit(0);
fs.appendFileSync('trace.txt',name+'\\n');
if(process.env.FAIL_RELEASE===name)process.exit(10);
if(name==='preparePublish')fs.mkdirSync('dist',{recursive:true});
if(name==='cleanupRelease')fs.rmSync('dist',{recursive:true,force:true});`);
    git('add','-A');git('commit','-m','Initial');const initial=git('rev-parse','HEAD');
    await writeFile(join(dir,'app','new.txt'),'authored change');
    const run=fail=>spawnSync(process.execPath,[...args,'publish'],{cwd:dir,encoding:'utf8',timeout:60000,env:{...process.env,FAIL_RELEASE:fail??''}});
    const trace=async()=> (await readFile(join(dir,'trace.txt'),'utf8')).trim().split('\n');
    let result=run('preparePublish');assert.notEqual(result.status,0,result.stdout);assert.equal(git('rev-parse','HEAD'),initial);assert.equal(git('tag','--list'),'');assert.deepEqual(await trace(),['preparePublish']);
    result=run('publishPackages');assert.notEqual(result.status,0,result.stdout);const committed=git('rev-parse','HEAD');assert.notEqual(committed,initial);assert.equal(git('tag','--list'),'');assert.ok((await stat(join(dir,'dist'))).isDirectory());
    assert.deepEqual(await trace(),['preparePublish','preparePublish','publishPackages']);
    result=run();assert.equal(result.status,0,result.stderr+'\n'+result.stdout);assert.equal(git('rev-parse','HEAD'),committed);assert.equal(git('rev-parse','v1.2.3^{}'),committed);assert.equal(git('ls-remote','origin','refs/tags/v1.2.3^{}').split('\t')[0],committed);
    assert.deepEqual(await trace(),['preparePublish','preparePublish','publishPackages','preparePublish','publishPackages','cleanupRelease']);await assert.rejects(stat(join(dir,'dist')));
    const before=await trace();result=run();assert.notEqual(result.status,0);assert.match(result.stdout+result.stderr,/Release tag already exists/);assert.deepEqual(await trace(),before);
});
