import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,readFile,mkdir,rm,symlink,stat} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
const {value,valueOrThrow}=require('@laoban/errors');

const {createExecutorRegistry,dispatch,fileArguments,relativeParts}=require('../src/index');

const {nativeExecutors}=require('../src/local');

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
