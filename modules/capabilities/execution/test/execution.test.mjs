import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,readFile,mkdir,rm,symlink,stat} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
const {value,valueOrThrow}=require('@laoban/errors');

const {createExecutorRegistry,dispatch,fileArguments,relativeParts}=require('../src/index');

const {nativeExecutors:createNativeExecutors,nativeFileAccess,localPublishToken,npmPublishExecutor}=require('../src/local');
const {inspectLocalPath,inspectLocalTarget,readLocalDirectoryEntries}=require('@laoban/filesystem-local');
const nativeExecutors=()=>createNativeExecutors(nativeFileAccess(inspectLocalPath,readLocalDirectoryEntries),inspectLocalTarget);

test('file argument grammar',()=>{
    assert.deepEqual(valueOrThrow(fileArguments("(a b, 'a,b', \"a\"\"b\", c\\d)")),['a b','a,b','a"b','c\\d']);
    for(const invalid of ['a','(a,)','(,a)','("foo)','("a"b)','(a(b))'])assert.ok(fileArguments(invalid).errors,invalid);
});
test('portable destination path policy',()=>{
    for(const path of ['.','../out','x/../out','C:relative','C:\\absolute','/absolute','//host/share','foo/NUL.txt','foo.','foo '])assert.ok(relativeParts(path).errors,path);
    assert.deepEqual(valueOrThrow(relativeParts('a\\b/c')),['a','b','c']);
});
test('open executor registry: third executor needs only registration',async()=>{
    const executor=async(request,sink)=>{sink({channel:'stdout',content:new TextEncoder().encode(request.command)});return value({kind:'completed'});};
    const registry=valueOrThrow(createExecutorRegistry(new Map([['custom',executor]])));
    assert.equal(registry.syntax.get('custom').executor,'custom');
    const chunks=[];assert.deepEqual(valueOrThrow(await dispatch(registry,'custom',{directory:tmpdir(),command:'hi'},c=>chunks.push(c))),{kind:'completed'});
    assert.equal(Buffer.from(chunks[0].content).toString(),'hi');
    assert.ok((await dispatch(registry,'missing',{directory:tmpdir(),command:'hi'},()=>{})).errors);
});
test('native file operations, idempotence, literal bytes, tail, copy and scope safety',async t=>{
    const dir=await mkdtemp(join(tmpdir(),'laoban-execution-'));t.after(()=>rm(dir,{recursive:true,force:true}));
    const registry=nativeExecutors(),run=async command=>{
        const chunks=[];const result=await dispatch(registry,'file',{directory:dir,command},c=>chunks.push(Buffer.from(c.content)));
        return {result,output:Buffer.concat(chunks).toString()};
    };
    for(const command of ['mkDir(out/nested)','mkDir(out/nested)'])assert.ok((await run(command)).result.value);
    await writeFile(join(dir,'source.txt'),'one\r\ntwo\r\nthree');
    assert.equal((await run('tail(source.txt,2)')).output,'two\r\nthree');
    assert.equal((await run('tail(source.txt,0)')).output,'');
    await writeFile(join(dir,'source.txt'),'one\ntwo\nthree\n');
    assert.equal((await run('tail(source.txt,2)')).output,'two\nthree\n');
    assert.equal((await run('cat(source.txt)')).output,'one\ntwo\nthree\n');
    assert.ok((await run('copyFile(source.txt,out/copied.txt)')).result.value);
    assert.equal(await readFile(join(dir,'out','copied.txt'),'utf8'),'one\ntwo\nthree\n');
    for(const command of ['copyFile(source.txt,out/copied.txt)','rmDir(.)','rmFile(out)','cat(out)','rmDir(../out)','unknown()'])
        assert.ok((await run(command)).result.errors,command);
    if(process.platform!=='win32'){
        await symlink(dir,join(dir,'out','link'));
        assert.ok((await run('rmFile(out/link/source.txt)')).result.errors);
    }
    for(const command of ['rmDir(out)','rmDir(out)','rmFile(source.txt)','rmFile(source.txt)'])assert.ok((await run(command)).result.value,command);
    await assert.rejects(stat(join(dir,'out')));
});
test('native shell reports actual exit and preserves output channels without changing cwd',async()=>{
    const cwd=process.cwd(),chunks=[];
    const result=await dispatch(nativeExecutors(),'shell',{directory:tmpdir(),command:'node -e "process.stdout.write(\'out\');process.stderr.write(\'err\');process.exit(7)"'},c=>chunks.push(c));
    assert.deepEqual(valueOrThrow(result),{kind:'exited',code:7});
    for(const [channel,content] of [['stdout','out'],['stderr','err']])assert.equal(Buffer.concat(chunks.filter(c=>c.channel===channel).map(c=>c.content)).toString(),content);
    assert.equal(process.cwd(),cwd);
});

test('native shell overlays child-specific environment without changing the parent or concurrent siblings',async()=>{
    const key='LAOBAN_EXECUTION_FIXTURE_SESSION',parentValue=process.env[key];
    const run=async v=>{
        const chunks=[];
        const result=await dispatch(nativeExecutors(),'shell',{directory:tmpdir(),env:{[key]:v},
            command:'node -e "process.stdout.write(process.env.LAOBAN_EXECUTION_FIXTURE_SESSION)"'},c=>chunks.push(Buffer.from(c.content)));
        assert.deepEqual(valueOrThrow(result),{kind:'exited',code:0});
        return Buffer.concat(chunks).toString();
    };
    assert.deepEqual(await Promise.all([run('session-a'),run('session-b')]),['session-a','session-b']);
    assert.equal(process.env[key],parentValue);
});

test('publication token is optional, process wins, dotenv is read only for publishing',async t=>{
    const dir=await mkdtemp(join(tmpdir(),'laoban-publish-token-'));t.after(()=>rm(dir,{recursive:true,force:true}));
    assert.equal(await localPublishToken(dir,{}),'');
    await writeFile(join(dir,'.env'),'NPM_TOKEN=fixture-only\nUNRELATED=ignored\n');
    assert.equal(await localPublishToken(dir,{}),'fixture-only');
    assert.equal(await localPublishToken(dir,{NPM_TOKEN:'process-only'}),'process-only');
    assert.equal(await localPublishToken(dir,{NPM_TOKEN:''}),'');
    const request={directory:dir,command:'pnpm publish --ignore-scripts'};
    let called=0,auth;
    const run=async (r,sink)=>{
        called++;
        assert.equal(r.command,request.command);
        if(!r.env?.NPM_TOKEN)return value({kind:'exited',code:0});
        assert.equal(r.env.NPM_TOKEN,'fixture-only');auth=r.env.PNPM_CONFIG_NPMRC_AUTH_FILE;
        assert.equal(await readFile(auth,'utf8'),'//registry.npmjs.org/:_authToken=${NPM_TOKEN}\n');
        assert.equal(r.env.UNRELATED,undefined);
        await sink({channel:'stdout',content:Buffer.from('a fixture-')});
        await sink({channel:'stdout',content:Buffer.from('only z')});
        await sink({channel:'stderr',content:Buffer.from('fixture-only')});
        return value({kind:'exited',code:7});
    };
    const output=[];
    const executor=npmPublishExecutor(run,()=>localPublishToken(dir,{}));
    assert.deepEqual((await executor(request,c=>output.push(Buffer.from(c.content)))).value,{kind:'exited',code:7});
    assert.equal(Buffer.concat(output).toString(),'a [REDACTED] z[REDACTED]');
    await assert.rejects(stat(auth),{code:'ENOENT'});
    assert.ok((await executor({...request,command:'pnpm install'},()=>{})).errors);
    assert.equal(called,1);
    assert.deepEqual((await npmPublishExecutor(run,async()=>'' )(request,()=>{})).value,{kind:'exited',code:0});
    assert.equal(called,2);
});

test('publication manifest is pure, repeatable, and replaces only release-specific workspace metadata',()=>{
    const {publicationManifest}=require('../src/publication');
    const source={name:'@scope/pkg',version:'0.0.0',private:false,main:'dist/index.js',types:'./dist/index.d.ts',
        exports:{'.':{development:'./src/index.ts',types:'./dist/index.d.ts',default:'./dist/index.js'},'./local':'./dist/local.js'},
        bin:{pkg:'./dist/index.js'},files:['dist/**/*.js','dist/**/*.d.ts'],scripts:{build:'tsc'},
        dependencies:{a:'workspace:*',external:'^5.0.0'},peerDependencies:{b:'workspace:^'},
        optionalDependencies:{c:'workspace:~'},devDependencies:{d:'workspace:*'},
        publishConfig:{directory:'dist',linkDirectory:false,access:'public',tag:'next'}};
    const before=JSON.stringify(source);
    for(const version of ['1.2.3','2.0.0-rc.1']){
        const result=valueOrThrow(publicationManifest(source,version));
        assert.equal(result.version,version);assert.equal(result.main,'./index.js');assert.equal(result.types,'./index.d.ts');
        assert.deepEqual(result.exports,{'.':{types:'./index.d.ts',default:'./index.js'},'./local':'./local.js'});
        assert.deepEqual(result.bin,{pkg:'./index.js'});
        assert.deepEqual(result.files,['**/*.js','**/*.d.ts']);
        assert.equal(result.scripts,undefined);assert.deepEqual(result.publishConfig,{access:'public',tag:'next'});
        assert.deepEqual(result.dependencies,{a:version,external:'^5.0.0'});
        assert.deepEqual(result.peerDependencies,{b:'^'+version});assert.deepEqual(result.optionalDependencies,{c:'~'+version});
        assert.deepEqual(result.devDependencies,{d:version});
        assert.deepEqual(publicationManifest(source,version),publicationManifest(source,version));
        assert.equal(JSON.stringify(source),before);
    }
    for(const overrides of [{private:true},{main:'src/index.ts'},{main:'./dist/../secret'},{main:'/dist/index.js'},{files:['.env']},{dependencies:{x:'workspace:../x'}},{exports:{development:'./src/index.ts'}}]){
        assert.ok(publicationManifest({...source,...overrides},'1.2.3').errors,JSON.stringify(overrides));
    }
});
test('native preparation requires real output, writes manifest only in dist and preserves authored files',async t=>{
    const dir=await mkdtemp(join(tmpdir(),'laoban-prepare-'));t.after(()=>rm(dir,{recursive:true,force:true}));
    const source=JSON.stringify({name:'pkg',version:'0.0.0',main:'dist/index.js',files:['dist/**/*.js']});
    await writeFile(join(dir,'package.json'),source);await writeFile(join(dir,'README.md'),'docs');
    const run=version=>dispatch(nativeExecutors(),'npm-prepare',{directory:dir,command:version},()=>{});
    assert.ok((await run('1.0.0')).errors);
    await mkdir(join(dir,'dist'));
    assert.ok((await run('1.0.0')).errors);
    await writeFile(join(dir,'dist','index.js'),'module.exports=42;');
    for(const version of ['1.0.0','2.0.0']){
        assert.ok((await run(version)).value);
        assert.equal(JSON.parse(await readFile(join(dir,'dist/package.json'),'utf8')).version,version);
        assert.equal(await readFile(join(dir,'dist/README.md'),'utf8'),'docs');
        assert.equal(await readFile(join(dir,'package.json'),'utf8'),source);
    }
});
