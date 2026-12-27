import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,readFile,mkdir,rm,symlink,stat} from 'node:fs/promises';
import {join,delimiter} from 'node:path';
import {tmpdir,availableParallelism} from 'node:os';
const {value,valueOrThrow}=require('@laoban/errors');

const {dispatch}=require('@laoban/execution');

const {nativeExecutors:createNativeExecutors,nativeFileAccess,localPublishToken,npmPublishExecutor,nativePnpmVersion}=require('../src/index');
const {inspectLocalPath,inspectLocalTarget,readLocalDirectoryEntries}=require('@laoban/filesystem-local');
const nativeExecutors=()=>createNativeExecutors(nativeFileAccess(require('@laoban/filesystem-local').nativePathOperations,inspectLocalPath,readLocalDirectoryEntries),inspectLocalTarget);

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
    await mkdir(join(dir,'dist'));
    await writeFile(join(dir,'dist','package.json'),JSON.stringify({name:'pkg',version:'2.1.0',publishConfig:{registry:'https://registry.npmjs.org/'}}));
    const request={directory:dir,command:'pnpm publish --ignore-scripts --no-git-checks'};
    let called=0,auth;
    const run=async (r,sink)=>{
        if(r.command.startsWith('npm view ')){
            await sink({channel:'stdout',content:Buffer.from(JSON.stringify({error:{code:'E404'}}))});
            return value({kind:'exited',code:1});
        }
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

test('native preparation requires real output, writes manifest only in dist and preserves authored files',async t=>{
    const dir=await mkdtemp(join(tmpdir(),'laoban-prepare-'));t.after(()=>rm(dir,{recursive:true,force:true}));
    const source=JSON.stringify({name:'pkg',version:'0.0.0',main:'dist/index.js',files:['dist/**/*.js']});
    await writeFile(join(dir,'package.json'),source);await writeFile(join(dir,'README.md'),'docs');
    const run=version=>dispatch(nativeExecutors(),'npm-prepare',{directory:dir,command:version},()=>{});
    assert.ok((await run('1.0.0')).errors);
    await mkdir(join(dir,'dist'));
    assert.ok((await run('1.0.0')).errors);
    await writeFile(join(dir,'dist','index.js'),'module.exports=42;');
    for(const [version,tag] of [['1.0.0','latest'],['2.0.0-alpha.1','next'],['2.0.0','latest']]){
        assert.ok((await run(version)).value);
        const prepared=JSON.parse(await readFile(join(dir,'dist/package.json'),'utf8'));
        assert.equal(prepared.version,version);assert.equal(prepared.publishConfig.tag,tag);
        assert.equal(await readFile(join(dir,'dist/README.md'),'utf8'),'docs');
        assert.equal(await readFile(join(dir,'package.json'),'utf8'),source);
    }
});

test('native pnpm version probe runs the fixed command through the host shim with no auto-pinning',async t=>{
    const directory=await mkdtemp(join(tmpdir(),'laoban-pnpm-probe-'));
    t.after(()=>rm(directory,{recursive:true,force:true}));
    const windows=process.platform==='win32';
    const executable=join(directory,windows?'pnpm.cmd':'pnpm');
    const success=windows
        ?'@echo off\r\nif not "%1"=="--version" exit /b 2\r\nif not "%COREPACK_ENABLE_NETWORK%"=="0" exit /b 3\r\nif not "%COREPACK_ENABLE_AUTO_PIN%"=="0" exit /b 4\r\nif not "%npm_config_manage_package_manager_versions%"=="false" exit /b 5\r\nif not "%COREPACK_ENABLE_PROJECT_SPEC%"=="0" exit /b 6\r\nif not "%npm_config_package_manager_strict%"=="false" exit /b 7\r\necho 99.88.77\r\n'
        :'#!/bin/sh\n[ "$1" = "--version" ] && [ "$COREPACK_ENABLE_NETWORK" = 0 ] && [ "$COREPACK_ENABLE_AUTO_PIN" = 0 ] && [ "$npm_config_manage_package_manager_versions" = false ] && [ "$COREPACK_ENABLE_PROJECT_SPEC" = 0 ] && [ "$npm_config_package_manager_strict" = false ] || exit 2\nprintf "99.88.77\\n"\n';
    const contrary={COREPACK_ENABLE_NETWORK:'1',COREPACK_ENABLE_AUTO_PIN:'1',COREPACK_ENABLE_PROJECT_SPEC:'1',
        npm_config_manage_package_manager_versions:'true',npm_config_package_manager_strict:'true'};
    const env={...process.env};
    const keys=new Set(Object.keys(contrary).map(key=>key.toLowerCase()));
    for(const key of Object.keys(env))if(keys.has(key.toLowerCase()))delete env[key];
    Object.assign(env,contrary);
    const pathKey=Object.keys(env).find(k=>k.toLowerCase()==='path')??'PATH';
    env[pathKey]=directory+delimiter+(env[pathKey]??'');
    const originalPath=process.env[pathKey];
    const run=()=>nativePnpmVersion(env);
    await writeFile(executable,success,{mode:0o755});
    assert.equal(await run(),'99.88.77');
    await writeFile(executable,windows?'@echo off\r\necho PRIVATE_TOKEN 1>&2\r\nexit /b 2\r\n':'#!/bin/sh\necho PRIVATE_TOKEN >&2\nexit 2\n',{mode:0o755});
    assert.equal(await run(),undefined);
    assert.equal(process.env[pathKey],originalPath);
});

test('execution defaults preserve host facts and strict structural equality',()=>{
    const {nativeExecutionDefaults}=require('../src');
    assert.equal(nativeExecutionDefaults.platform(),process.platform);
    assert.equal(nativeExecutionDefaults.defaultWorkers,availableParallelism());
    const equal=nativeExecutionDefaults.sameScriptData;
    assert.equal(equal({a:[1,2],b:null},{b:null,a:[1,2]}),true);
    assert.equal(equal({a:0},{a:-0}),false);
    assert.equal(equal({a:undefined},{}),false);
});

test('native command capacity uses conservative shell budgets in host-specific units and is registered',()=>{
    const {nativeCommandCapacity}=require('../src/index');
    const request=command=>({directory:process.cwd(),command});
    const win=nativeCommandCapacity('win32'),posix=nativeCommandCapacity('linux');
    assert.equal(valueOrThrow(win('shell',request('x'.repeat(7000)))),true);
    assert.equal(valueOrThrow(win('shell',request('x'.repeat(7001)))),false);
    assert.equal(valueOrThrow(win('shell',request('😀'.repeat(3501)))),false);
    assert.equal(valueOrThrow(posix('shell',request('é'.repeat(50000)))),true);
    assert.equal(valueOrThrow(posix('shell',request('é'.repeat(50001)))),false);
    assert.match(win('file',request('pwd')).errors[0],/not defined/);
    assert.equal(valueOrThrow(nativeExecutors().commandCapacity('shell',request('echo hi'))),true);
});


test('publication resumes exact prepared versions and fails closed on registry errors',async t=>{
    const dir=await mkdtemp(join(tmpdir(),'laoban-resume-'));t.after(()=>rm(dir,{recursive:true,force:true}));
    await mkdir(join(dir,'dist'));
    await writeFile(join(dir,'dist','package.json'),JSON.stringify({name:'@test/pkg',version:'2.1.0',publishConfig:{registry:'https://registry.npmjs.org/'}}));
    const request={directory:dir,command:'pnpm publish --ignore-scripts --no-git-checks'};
    for(const [code,response,uploads,success] of [[0,'@test/pkg@2.1.0',0,true],[1,{error:{code:'E404'}},1,true],[1,{error:{code:'E401'}},0,false],[1,{error:{code:'E503'}},0,false],[0,'@test/pkg@2.0.0',0,false]]){
        let count=0;
        const run=async(r,sink)=>{
            if(r.command.startsWith('npm view ')){
                assert.match(r.command,/@test\/pkg@2\.1\.0/);
                await sink({channel:'stdout',content:Buffer.from(JSON.stringify(response))});
                return value({kind:'exited',code});
            }
            assert.equal(r.command,request.command);count++;return value({kind:'exited',code:0});
        };
        const result=await npmPublishExecutor(run,async()=> '')(request,()=>{});
        assert.equal(count,uploads);assert.equal('value' in result,success);
    }
});

test('publication Git validation distinguishes dirty, wrong branch, remote mismatch and Git failure',async()=>{
    const {publicationGitCheck}=require('../src');
    const sha='a'.repeat(40);
    for(const [branch,status,remote,fail,expected] of [
        ['master','',sha,false,null],['main','',sha,false,null],['feature','',sha,false,/master or main/],
        ['master',' M file',sha,false,/clean working tree/],['master','', 'b'.repeat(40),false,/differs from origin/],
        ['master','',sha,true,/status --porcelain failed.*index lock/]]){
        const run=async(r,sink)=>{
            const command=r.command;
            const output=command.includes('symbolic-ref')?branch:command.includes('status')?status:command.includes('rev-parse')?sha:remote+'\trefs/heads/'+branch;
            if(fail&&command.includes('status')){await sink({channel:'stderr',content:Buffer.from('index lock')});return value({kind:'exited',code:1});}
            await sink({channel:'stdout',content:Buffer.from(output)});return value({kind:'exited',code:0});
        };
        const result=await publicationGitCheck(run)({directory:process.cwd(),command:'validate-git'},()=>{});
        if(expected)assert.match(result.errors.join(' '),expected);else assert.deepEqual(result.value,{kind:'completed'});
    }
});

test('verification distinguishes exact identity, E404 and inconclusive registry responses',async()=>{
    const {npmVerifyExecutor}=require('../src');
    const identity='@test/pkg@2.1.0-alpha.3';
    const command='npm view "'+identity+'" _id --json --prefer-online --registry=https://registry.npmjs.org/ --fetch-retries=0 --fetch-timeout=10000';
    for(const [code,response,expected] of [
        [0,JSON.stringify(identity),'published'],
        [1,JSON.stringify({error:{code:'E404'}}),'not-visible'],
        [1,JSON.stringify({error:{code:'E401'}}),'unknown'],
        [1,JSON.stringify({error:{code:'E503'}}),'unknown'],
        [0,JSON.stringify('@test/pkg@2.0.0'),'unknown'],
        [0,JSON.stringify({error:{code:'E404'}}),'unknown'],
        [1,'malformed','unknown'],
        [1,'','unknown']
    ]){
        const chunks=[];let calls=0;
        const verify=npmVerifyExecutor(async(r,sink)=>{
            calls++;assert.equal(r.command,command);
            await sink({channel:'stdout',content:Buffer.from(response)});
            return value({kind:'exited',code});
        });
        const result=await verify({directory:process.cwd(),command},c=>chunks.push(Buffer.from(c.content)));
        assert.equal(calls,1);
        const actual='value' in result?'published':result.reference==='npm:E404'?'not-visible':'unknown';
        assert.equal(actual,expected);
        assert.equal(Buffer.concat(chunks).toString().trim(),response);
    }
    let called=false;
    const executor=npmVerifyExecutor(async()=>{called=true;throw Error('must not execute');});
    assert.ok((await executor({directory:process.cwd(),command:'pnpm publish'},()=>{})).errors);
    assert.equal(called,false);
});
