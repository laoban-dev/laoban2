import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {tmpdir} from 'node:os';
import {isAbsolute,posix,win32} from 'node:path';
const {value,valueOrThrow}=require('@laoban/errors');

const {createExecutorRegistry,dispatch,fileArguments,relativeParts,target}=require('../src/index');


test('file argument grammar',()=>{
    assert.deepEqual(valueOrThrow(fileArguments("(a b, 'a,b', \"a\"\"b\", c\\d)")),['a b','a,b','a"b','c\\d']);
    for(const invalid of ['a','(a,)','(,a)','("foo)','("a"b)','(a(b))'])assert.ok(fileArguments(invalid).errors,invalid);
});
test('portable destination path policy',()=>{
    for(const path of ['.','../out','x/../out','C:relative','C:\\absolute','/absolute','//host/share','foo/NUL.txt','foo.','foo '])assert.ok(relativeParts({windowsIsAbsolute:win32.isAbsolute},path).errors,path);
    assert.deepEqual(valueOrThrow(relativeParts({windowsIsAbsolute:win32.isAbsolute},'a\\b/c')),['a','b','c']);
});
test('open executor registry: third executor needs only registration',async()=>{
    const executor=async(request,sink)=>{sink({channel:'stdout',content:new TextEncoder().encode(request.command)});return value({kind:'completed'});};
    const registry=valueOrThrow(createExecutorRegistry({isAbsolute},new Map([['custom',executor]])));
    assert.equal(registry.syntax.get('custom').executor,'custom');
    const chunks=[];assert.deepEqual(valueOrThrow(await dispatch(registry,'custom',{directory:tmpdir(),command:'hi'},c=>chunks.push(c))),{kind:'completed'});
    assert.equal(Buffer.from(chunks[0].content).toString(),'hi');
    assert.ok((await dispatch(registry,'missing',{directory:tmpdir(),command:'hi'},()=>{})).errors);
});
test('publication manifest is pure, repeatable, and replaces only release-specific workspace metadata',()=>{
    const {publicationManifest}=require('../src/index');
    const source={name:'@scope/pkg',version:'0.0.0',private:false,main:'dist/index.js',types:'./dist/index.d.ts',
        exports:{'.':{development:'./src/index.ts',types:'./dist/index.d.ts',default:'./dist/index.js'},'./local':'./dist/local.js'},
        bin:{pkg:'./dist/index.js'},files:['dist/**/*.js','dist/**/*.d.ts'],scripts:{build:'tsc'},
        dependencies:{a:'workspace:*',external:'^5.0.0'},peerDependencies:{b:'workspace:^'},
        optionalDependencies:{c:'workspace:~'},devDependencies:{d:'workspace:*'},
        publishConfig:{directory:'dist',linkDirectory:false,access:'public'}};
    const before=JSON.stringify(source);
    for(const [version,tag] of [['1.2.3','latest'],['2.0.0-alpha.1','next'],['2.0.0-beta.2','next'],['2.0.0-rc.1','next'],['2.0.0+build-with-dashes','latest']]){
        const result=valueOrThrow(publicationManifest(source,version));
        assert.equal(result.version,version);assert.equal(result.main,'./index.js');assert.equal(result.types,'./index.d.ts');
        assert.deepEqual(result.exports,{'.':{types:'./index.d.ts',default:'./index.js'},'./local':'./local.js'});
        assert.deepEqual(result.bin,{pkg:'./index.js'});
        assert.deepEqual(result.files,['**/*.js','**/*.d.ts']);
        assert.equal(result.scripts,undefined);assert.deepEqual(result.publishConfig,{access:'public',tag});
        assert.deepEqual(result.dependencies,{a:version,external:'^5.0.0'});
        assert.deepEqual(result.peerDependencies,{b:'^'+version});assert.deepEqual(result.optionalDependencies,{c:'~'+version});
        assert.deepEqual(result.devDependencies,{d:version});
        assert.deepEqual(publicationManifest(source,version),publicationManifest(source,version));
        assert.equal(JSON.stringify(source),before);
    }
    assert.equal(valueOrThrow(publicationManifest({...source,publishConfig:{...source.publishConfig,tag:'custom'}},'1.2.3')).publishConfig.tag,'custom');
    for(const overrides of [{private:true},{main:'src/index.ts'},{main:'./dist/../secret'},{main:'/dist/index.js'},{files:['.env']},{dependencies:{x:'workspace:../x'}},{exports:{development:'./src/index.ts'}}]){
        assert.ok(publicationManifest({...source,...overrides},'1.2.3').errors,JSON.stringify(overrides));
    }
});


test('executor request and file target use the injected path dialect, not the host',async()=>{
    const root='C:\\Repo',paths={...win32,windowsIsAbsolute:win32.isAbsolute};
    const executor=async()=>value({kind:'completed'});
    const windows=valueOrThrow(createExecutorRegistry(paths,new Map([['custom',executor]])));
    const unix=valueOrThrow(createExecutorRegistry(posix,new Map([['custom',executor]])));
    const request={directory:root,command:'run'};
    assert.deepEqual(valueOrThrow(await dispatch(windows,'custom',request,()=>{})),{kind:'completed'});
    assert.match((await dispatch(unix,'custom',request,()=>{})).errors.join(' '),/must be absolute/);
    const seen=[];
    const access={paths,inspect:async path=>{seen.push(path);return path===root?'directory':undefined;}};
    const result=valueOrThrow(await target(access,root,'nested/file.txt'));
    assert.deepEqual(seen,[root,win32.join(root,'nested')]);
    assert.equal(result.path,win32.join(root,'nested','file.txt'));
    assert.deepEqual(result.missingParents,[win32.join(root,'nested')]);
    assert.match((await target(access,root,'D:\\outside')).errors.join(' '),/portable relative path/);
});
