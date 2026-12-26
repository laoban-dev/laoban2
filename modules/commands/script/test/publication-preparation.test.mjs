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
    assert.deepEqual(build.map(n=>n.action.command),['pnpm --silent laoban update','pnpm --silent laoban check --build']);
    const pub=publish.nodes.filter(n=>n.action.executor==='npm-publish'&&n.action.command!=='validate-git'),prepare=plan.nodes.filter(n=>n.action.executor==='npm-prepare');assert.ok(pub.length>1);
    assert.equal(prepare.length,pub.length);
    assert.equal(build[0].action.quiet,true);assert.equal(build[1].action.quiet,undefined);
    assert.ok(prepare.every(n=>n.action.quiet===true));
    const version=parse(await readFile(join(root,'.laoban','version.yaml'),'utf8')).version;
    assert.ok(prepare.every(n=>n.action.command===version&&reachable(plan,n.id,build[1].id)));
    const byName=new Map(pub.map(n=>[n.target.module,n]));
    const checks=publish.nodes.filter(n=>n.action.command==='validate-git');
    assert.equal(checks.length,1);assert.equal(checks[0].target.scope,'workspace');
    assert.equal(publish.nodes.length,pub.length+1);
    assert.ok(pub.every(n=>reachable(publish,n.id,checks[0].id)));
    for(const n of pub){
        assert.equal(n.action.command,'pnpm publish --ignore-scripts --no-git-checks');
        assert.equal(n.action.status,true);assert.equal(n.action.stopOnError,true);
        const pkg=await read(join(n.action.directory,'package.json'));
        for(const [name,version] of Object.entries(pkg.dependencies??{}))if(version.startsWith('workspace:')){
            assert.ok(byName.has(name));assert.ok(reachable(publish,n.id,byName.get(name).id),pkg.name+' -> '+name);
        }
    }
    const verify=planFor('verifyPublish','--build');
    assert.deepEqual(verify.nodes.map(n=>n.target.module).sort(),pub.map(n=>n.target.module).sort());
    for(const n of verify.nodes){
        assert.equal(n.action.executor,'npm-verify');
        assert.equal(n.action.command,'npm view "'+n.target.module+'@'+version+'" _id --json --prefer-online --registry=https://registry.npmjs.org/ --fetch-retries=0 --fetch-timeout=10000');
        assert.equal(n.action.status,true);assert.equal(n.action.stopOnError,true);
    }
    const cleanup=planFor('cleanupRelease','--build');
    assert.ok(!byName.has('@laoban/command-workflows'));
    assert.deepEqual(cleanup.nodes.map(n=>n.target.module).sort(),[...byName.keys(),'@laoban/command-workflows'].sort());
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
        'require(process.argv[1]).npmPrepareExecutor(require(process.argv[2]).inspectLocalPath)({directory:process.cwd(),command:"1.2.3"},()=>{}).then(r=>{if(r.errors){console.error(r.errors);process.exitCode=1}})',
        createRequire(import.meta.url).resolve('@laoban/node-execution'),createRequire(import.meta.url).resolve('@laoban/filesystem-local')],{cwd:dir,encoding:'utf8',env:{...process.env,TS_NODE_PROJECT:join(root,'tsconfig.json')}});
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
    assert.equal(packaged.publishConfig.tag,'latest');assert.equal(packaged.version,'1.2.3');assert.equal(packaged.main,'./index.js');
    assert.ok(files.has('package/index.js'));assert.equal(JSON.parse(await readFile(join(dir,'package.json'),'utf8')).version,'0.0.0');
});

test('native pnpm uses the managed workspace release tag for child-module publication', {timeout:90000}, async t=>{
    const {mkdtemp,mkdir,writeFile,rm}=await import('node:fs/promises');
    const {tmpdir}=await import('node:os');
    const {spawn}=await import('node:child_process');
    const {createServer}=await import('node:http');
    const {once}=await import('node:events');
    const dir=await mkdtemp(join(tmpdir(),'laoban-release-tag-'));
    t.after(()=>rm(dir,{recursive:true,force:true}));
    const module=join(dir,'modules','fixture'),dist=join(module,'dist');
    await mkdir(dist,{recursive:true});
    const received=[];
    const server=createServer(async(req,res)=>{
        res.setHeader('content-type','application/json');
        if(req.method!=='PUT'){res.writeHead(404);res.end('{}');return;}
        try{
            const parts=[];for await(const chunk of req)parts.push(chunk);
            received.push(JSON.parse(Buffer.concat(parts).toString())['dist-tags']);
            res.writeHead(201);res.end('{"ok":true}');
        }catch{res.writeHead(400);res.end('{}');}
    });
    server.listen(0,'127.0.0.1');await once(server,'listening');
    t.after(()=>{server.closeAllConnections();return new Promise(resolve=>server.close(resolve));});
    const host='127.0.0.1:'+server.address().port,registry='http://'+host+'/';
    // No real registry or credentials: both command and manifest explicitly target localhost.
    const userConfig=join(dir,'.npmrc');
    await writeFile(userConfig,'//'+host+'/:_authToken=fixture\n');
    await writeFile(join(dir,'package.json'),'{"private":true}');
    await writeFile(join(dist,'index.js'),'module.exports=42;');
    const template=await readFile(join(root,'.laoban/templates/workspace/pnpm-workspace.yaml'),'utf8');
    const name='laoban-local-tag-fixture';
    const source=JSON.stringify({name,version:'0.0.0',main:'dist/index.js',files:['dist/**/*.js'],publishConfig:{directory:'dist',linkDirectory:false,registry}});
    await writeFile(join(module,'package.json'),source);
    const require=createRequire(import.meta.url);
    const {npmPrepareExecutor}=require('@laoban/node-execution');
    const {inspectLocalPath}=require('@laoban/filesystem-local');
    for(const [version,tag] of [['2.0.0-alpha.1','next'],['2.0.0','latest']]){
        await writeFile(join(dir,'pnpm-workspace.yaml'),template.replace('${releaseTag}',tag).replace('modules/capabilities/*','modules/*'));
        const result=await npmPrepareExecutor(inspectLocalPath)({directory:module,command:version},()=>{});
        assert.ok(result.value,result.errors?.join('\n'));
        assert.equal((await read(join(dist,'package.json'))).publishConfig.tag,tag);
        assert.equal(await readFile(join(module,'package.json'),'utf8'),source);
        const child=spawn('pnpm',['publish','--ignore-scripts','--no-git-checks','--registry',registry],{
            cwd:module,shell:process.platform==='win32',
            env:{...process.env,NPM_CONFIG_USERCONFIG:userConfig,NPM_CONFIG_REGISTRY:registry,NPM_TOKEN:'fixture',NODE_AUTH_TOKEN:'fixture'},
            timeout:30000
        });
        let output='';child.stdout.on('data',c=>output+=c);child.stderr.on('data',c=>output+=c);
        const [status]=await once(child,'close');
        assert.equal(status,0,output);
        assert.deepEqual(received.at(-1),{[tag]:version});
    }
    assert.equal(received.length,2);
});

test('verification report stays short for 270 packages while full and JSON retain every result',()=>{
    const {renderVerificationReport}=createRequire(import.meta.url)('../src/verification-report');
    const nodes=new Map(),results=[];
    for(let i=0;i<270;i++){
        const id=String(i),module='@fixture/pkg-'+id;
        nodes.set(id,{target:{module},action:{directory:'modules/'+id}});
        results.push(i===268?{id,kind:'failed',outcome:{errors:['Not visible (E404)'],reference:'npm:E404'}}:
            i===269?{id,kind:'failed',outcome:{errors:['Registry lookup failed (E503)']}}:
            {id,kind:'success',outcome:{value:{kind:'completed'}}});
    }
    const result={results,skipped:0,succeeded:false},plan={graph:{nodes}},session='2026-12-26-001-verifyPublish';
    const compact=renderVerificationReport(result,plan,'2.1.0',session,[],{});
    assert.match(compact,/270 checked: 268 published, 1 not visible, 1 unknown/);
    assert.doesNotMatch(compact,/@fixture\/pkg-0\s/);
    assert.equal(compact.split('\n').filter(line=>line.startsWith('@fixture/')).length,2);
    const full=renderVerificationReport(result,plan,'2.1.0',session,[],{full:true});
    assert.equal(full.split('\n').filter(line=>line.startsWith('@fixture/')).length,270);
    const json=JSON.parse(renderVerificationReport(result,plan,'2.1.0',session,[],{json:true}));
    assert.equal(json.rows.length,270);
    assert.deepEqual(json.summary,{total:270,published:268,notVisible:1,unknown:1});
    assert.equal(json.session,session);
});
