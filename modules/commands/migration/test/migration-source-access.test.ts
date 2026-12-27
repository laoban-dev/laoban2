import {test} from 'node:test';
import assert from 'node:assert/strict';
import {posix,win32} from 'node:path';
import {jsonFileFormat} from '@laoban/config-discovery';
import type {LocalFileAccess,PathOperations,StructuredFileFormats} from '@laoban/config-discovery';
import {bundledTarget,findMigrationRoot,migrationSourceAccess} from '../src/migration-source-access';
import {validateLegacyModule} from '../src/migration-document-validation';

const formats:StructuredFileFormats=new Map([['json',jsonFileFormat]]);
type Kind=Awaited<ReturnType<LocalFileAccess['inspect']>>;
const setup=(paths:PathOperations,root:string,resources:ReadonlyMap<string,string>=new Map())=>{
    const entries=new Map<string,Kind>([[root,'directory']]),contents=new Map<string,string>();
    const inspected:string[]=[],reads:string[]=[];
    const files:LocalFileAccess={
        paths,canonicalPath:async path=>path,pathIdentity:path=>path,readDirectoryEntries:async()=>[],
        inspect:async path=>entries.get(path),
        inspectEntry:async path=>{inspected.push(path);return entries.get(path);},
        readBytes:async path=>{
            reads.push(path);
            const content=contents.get(path);
            if(content===undefined)throw Error('unreadable file');
            return new TextEncoder().encode(content);
        }
    };
    const put=(relative:string,kind:Kind,text?:string)=>{
        const path=paths.join(root,relative);
        entries.set(path,kind);
        if(text!==undefined)contents.set(path,text);
        return path;
    };
    return {files,source:migrationSourceAccess(files,paths,formats,root,resources),put,inspected,reads};
};
const nativePaths=(p:typeof posix):PathOperations=>({...p,windowsIsAbsolute:win32.isAbsolute});
for(const [p,root] of [[posix,'/repo'],[win32,'C:\\repo']] as const){
    test('safe native acquisition checks ancestors and uses only the supplied path port: '+root,async()=>{
        const {source,put,inspected,reads}=setup(nativePaths(p),root);
        const folder=put('modules','directory');
        const path=put('modules/item.json','file','{"name":"item","template":"node"}');
        assert.deepEqual(await source.document(path),{
            file:{path:'modules/item.json',state:'valid',name:'item',template:'node'},
            document:{name:'item',template:'node'},diagnostics:[]
        });
        assert.deepEqual(inspected,[folder,path]);assert.deepEqual(reads,[path]);
        assert.equal(source.legacyTarget(root,'../outside'),undefined);
        assert.equal(source.legacyTarget(root,'https://example.org/config'),undefined);
        const outside=p.resolve(root,'../outside.json');
        await assert.rejects(source.ordinary(outside),/Path outside project/);
        assert.deepEqual(inspected,[folder,path]);
    });
}
test('bundle aliases resolve inside bundle only, never inspect or read native paths',async()=>{
    const {source,inspected,reads}=setup(nativePaths(posix),'/repo',new Map([
        ['templates/node/.template.json','{"name":"node"}'],
        ['templates/shared/package.json','{}']
    ]));
    assert.equal(source.legacyTarget('/repo','@laoban@/templates/node'),'@laoban@/templates/node');
    assert.equal(bundledTarget('@laoban@/templates/node','../shared/package.json'),'@laoban@/templates/shared/package.json');
    for(const ref of ['../../../escape','@laoban@/a/../b','@laoban@/a//b','@laoban@/a\\b','@laoban@broken','https://example.org/x'])
        assert.equal(source.legacyTarget('@laoban@/templates/node',ref),undefined,ref);
    assert.equal(await source.ordinary('@laoban@/templates/node'),'directory');
    assert.equal(await source.ordinary('@laoban@/templates/node/.template.json'),'file');
    assert.equal((await source.document('@laoban@/templates/node/.template.json')).file.name,'node');
    assert.deepEqual(await source.document('@laoban@/missing.json'),{file:{path:'@laoban@/missing.json',state:'missing'},diagnostics:[]});
    assert.deepEqual(inspected,[]);assert.deepEqual(reads,[]);
});
test('missing ancestors, links and wrong-kind entries never read a descriptor',async()=>{
    const {source,put,inspected,reads}=setup(nativePaths(posix),'/repo');
    const linked=put('.laoban','symlink');
    const linkedDoc=put('.laoban/config.json','file','{}');
    const result=await source.document(linkedDoc);
    assert.equal(result.file.state,'invalid');assert.equal(result.diagnostics[0]?.code,'read-failed');
    assert.deepEqual(inspected,[linked]);
    const missing=await source.document('/repo/missing/file.json');
    assert.equal(missing.file.state,'missing');
    const dir=put('dir.json','directory');
    assert.equal((await source.document(dir)).diagnostics[0]?.code,'not-ordinary-file');
    const leaf=put('link.json','symlink');
    assert.equal((await source.document(leaf)).diagnostics[0]?.code,'not-ordinary-file');
    assert.deepEqual(reads,[]);
});
test('invalid parsed evidence retains identity and findings; other acquisitions continue',async()=>{
    const {source,put}=setup(nativePaths(posix),'/repo');
    const path=put('bad.json','file','{"name":"visible","template":"node","guards":null}');
    const invalid=await source.document(path,d=>validateLegacyModule('bad.json',d));
    assert.deepEqual(invalid.file,{path:'bad.json',state:'invalid',name:'visible',template:'node'});
    assert.deepEqual(invalid.document,{name:'visible',template:'node',guards:null});
    assert.deepEqual(invalid.diagnostics,[{severity:'error',code:'invalid-legacy-module',path:'bad.json',message:'guards must be an object'}]);
    assert.equal((await source.document(put('broken.json','file','{'))).file.state,'invalid');
    assert.equal((await source.document(put('unreadable.json','file'))).diagnostics[0]?.code,'invalid-document');
    assert.equal((await source.document(put('array.json','file','[]'))).diagnostics[0]?.message,'Expected an object');
    const warned=await source.document(put('ok.json','file','{}'),()=>[{severity:'warning',code:'review',path:'ok.json',message:'Review'}]);
    assert.equal(warned.file.state,'valid');assert.equal(warned.diagnostics.length,1);
});
test('root discovery preserves nearest marker and Git boundary',async()=>{
    const {files,put}=setup(nativePaths(posix),'/repo');
    put('laoban.json','file','{}');
    const child=put('child','directory'),nested=put('child/nested','directory');
    put('child/.laoban','directory');
    assert.deepEqual(await findMigrationRoot(files,files.paths,nested),{value:child});
    const git=put('checkout','directory');put('checkout/.git','directory');
    assert.deepEqual(await findMigrationRoot(files,files.paths,git),{errors:['No Laoban 1 or Laoban 2 project found above /repo/checkout']});
});

test('independent checks continue after invalid results and retain prior findings if a later check throws',async()=>{
    const {source,put}=setup(nativePaths(posix),'/repo');
    const path=put('checks.json','file','{"name":"item"}');
    const first={severity:'error' as const,code:'first',path:'checks.json',message:'invalid first'};
    const second={severity:'warning' as const,code:'second',path:'checks.json',message:'review second'};
    const complete=await source.document(path,()=>[first],()=>[second]);
    assert.deepEqual(complete.diagnostics,[first,second]);
    assert.equal(complete.file.state,'invalid');assert.equal(complete.file.name,'item');
    const broken=await source.document(path,()=>[first],()=>[second],()=>{throw Error('bad validator');});
    assert.deepEqual(broken.diagnostics,[first,second,{severity:'error',code:'read-failed',path:'checks.json',message:'Error: bad validator'}]);
    assert.equal(broken.file.state,'invalid');assert.equal(broken.document,undefined);
});
