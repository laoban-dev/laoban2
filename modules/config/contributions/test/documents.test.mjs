import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
const testFormats=require('../src/structured-formats').standardFileFormats();
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm,realpath} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
const {decodeDocument,findWorkspaceRoot,findConfigFile,readLocalDocument}=require('../src/index');

const {localFileAccess}=require('@laoban/filesystem-local');

const {valueOrThrow}=require('@laoban/errors');


const bytes = text => new TextEncoder().encode(text);
const decode = (file,text) => decodeDocument(file,bytes(text),testFormats);
const failed = (result, pattern) => assert.match(result.errors?.join('\n') ?? '',pattern);

test('strict JSON by case-insensitive extension and YAML otherwise; raw types preserved',()=>{
    const expected={name:'hello',enabled:false,items:[1,null,'abc'],unknown:{one:2}};
    assert.deepEqual(valueOrThrow(decode('file.JSON',JSON.stringify(expected))),expected);
    assert.deepEqual(valueOrThrow(decode('file.yaml','name: hello\nenabled: false\nitems: [1, null, abc]\nunknown: {one: 2}')),expected);
    failed(decode('file.JSON','name: hello'),/file.JSON/);
    assert.equal(valueOrThrow(decode('file.yaml','false')),false);
    assert.equal(valueOrThrow(decode('file.yaml','2025-01-01')),'2025-01-01');
});

test('decoder rejects malformed YAML, duplicate keys, extra documents, custom tags and non-JSON structures',()=>{
    for(const text of ['name: [','name: a\nname: b','name: a\n---\nname: b','name: !unknown value','x: .inf','x: &a [*a]', '? [x,y]\n: z'])
        failed(decode('broken.yaml',text),/broken.yaml/);
    failed(decodeDocument('bad.yaml',new Uint8Array([0xff]),testFormats),/bad.yaml/);
    failed(decode('bad.json','1e999'),/bad.json/);
    const recursive=decode('good.yaml','x: &a {enabled: true}\ny: *a');
    assert.deepEqual(valueOrThrow(recursive),{x:{enabled:true},y:{enabled:true}});
});

test('read failures stay ErrorsOr and identify the file',async()=>{
    failed(await readLocalDocument(async()=>{throw Error('denied')},'root.yaml',testFormats),/root.yaml.*denied/);
});

test('workspace lookup is an injected acquisition policy, does not read configuration',async()=>{
    const root=resolve('workspace'), child=join(root,'modules','src');
    const dirs=new Set([child,join(root,'.laoban')]);
    const files={canonicalPath:async p=>p,inspect:async p=>dirs.has(p)?'directory':undefined,readBytes:async()=>{throw Error('must not read')}};
    assert.equal(valueOrThrow(await findWorkspaceRoot(files,child)),root);
    dirs.clear();dirs.add(child);
    failed(await findWorkspaceRoot(files,child),/No .laoban directory found/);
    dirs.add(join(root,'.laoban')); dirs.add(join(child,'.laoban'));
    assert.equal(valueOrThrow(await findWorkspaceRoot(files,child)),child);
    failed(await findConfigFile(files,child),/Missing workspace configuration/);
    failed(await findWorkspaceRoot(files,''),/must not be empty/);
    failed(await findWorkspaceRoot(files,join(root,'missing')),/does not exist/);
});

test('native nearest marker, explicit missing path, file path and incomplete workspace (Haskell native discovery)',async t=>{
    const root=await mkdtemp(join(tmpdir(),'laoban-root-'));t.after(()=>rm(root,{recursive:true,force:true}));
    const child=join(root,'nested'), deep=join(root,'modules','hello','src');
    await mkdir(join(root,'.laoban'));await writeFile(join(root,'.laoban','laoban.yaml'),'{}');
    await mkdir(join(child,'.laoban'),{recursive:true});await mkdir(deep,{recursive:true});
    assert.equal(valueOrThrow(await findWorkspaceRoot(localFileAccess,deep)),await realpath(root));
    assert.equal(valueOrThrow(await findConfigFile(localFileAccess,deep)),await realpath(join(root,'.laoban','laoban.yaml')));
    assert.equal(valueOrThrow(await findWorkspaceRoot(localFileAccess,child)),await realpath(child));
    failed(await findConfigFile(localFileAccess,child),/Missing workspace configuration/);
    failed(await findWorkspaceRoot(localFileAccess,join(root,'missing')),/does not exist/);
    failed(await findWorkspaceRoot(localFileAccess,join(root,'.laoban','laoban.yaml')),/not a directory/);
});

test('standard format codecs retain exact legacy bytes, strict decoding and fresh registries',()=>{
    const {standardFileFormats}=require('../src/index');
    const {stringify}=require('yaml');
    const registry=standardFileFormats(), document={name:'demo',enabled:false,items:[1,null,'two']};
    assert.deepEqual([...registry.keys()],['json','yaml']);
    for(const [name,codec] of registry){
        const oldBytes=bytes(name==='json'?JSON.stringify(document,null,2)+'\n':stringify(document));
        assert.deepEqual(valueOrThrow(codec.serialise(document)),oldBytes);
        assert.deepEqual(codec.parse('wrong.extension.'+name,oldBytes),decodeDocument('wrong.extension.'+name,oldBytes,testFormats));
        for(const bad of [bytes('name: ['),bytes('name: a\nname: b'),new Uint8Array([255])])
            assert.deepEqual(codec.parse('wrong.extension.'+name,bad),decodeDocument('wrong.extension.'+name,bad,testFormats));
    }
    registry.delete('json');
    assert.ok(standardFileFormats().has('json'));
});

test('extension selection uses the injected codecs and preserves the YAML fallback',()=>{
    const calls=[];
    const codec=name=>({parse:(file,input)=>{calls.push([name,file]);return {value:new TextDecoder().decode(input)};}});
    const formats=new Map([['json',codec('json')],['yaml',codec('yaml')],['third',codec('third')]]);
    for(const file of ['a.JSON','a.YML','a','a.unknown','a.THIRD'])
        assert.equal(valueOrThrow(decodeDocument(file,bytes('sentinel'),formats)),'sentinel');
    assert.deepEqual(calls,[['json','a.JSON'],['yaml','a.YML'],['yaml','a'],['yaml','a.unknown'],['third','a.THIRD']]);
    failed(decodeDocument('a.unknown',bytes('sentinel'),new Map()),/no structured file format/);
});
