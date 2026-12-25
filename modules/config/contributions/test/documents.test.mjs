import * as nodePaths from 'node:path';
const testPaths={...nodePaths,windowsIsAbsolute:nodePaths.win32.isAbsolute};
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
const {standardFileFormats,jsonFileFormat}=require('../src/structured-formats');
const testFormats=standardFileFormats(jsonFileFormat);
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm,realpath} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
const {decodeDocument,findWorkspaceRoot,findConfigFile,readLocalDocument}=require('../src/index');

const {localFileAccess}=require('@laoban/filesystem-local');

const {valueOrThrow}=require('@laoban/errors');


const bytes = text => new TextEncoder().encode(text);
const decode = (file,text) => decodeDocument(testPaths,file,bytes(text),testFormats);
const failed = (result, pattern) => assert.match(result.errors?.join('\n') ?? '',pattern);

test('strict JSON decoder preserves data and rejects malformed/non-finite values',()=>{
    const expected={name:'hello',enabled:false,items:[1,null,'abc'],unknown:{one:2}};
    assert.deepEqual(valueOrThrow(decode('file.JSON',JSON.stringify(expected))),expected);
    failed(decode('file.JSON','name: hello'),/file.JSON/);
    failed(decode('bad.json','1e999'),/bad.json/);
    failed(decodeDocument(testPaths,'bad.json', new Uint8Array([255]),testFormats),/bad.json/);
});

test('read failures stay ErrorsOr and identify the file',async()=>{
    failed(await readLocalDocument(testPaths,async()=>{throw Error('denied')},'root.yaml',testFormats),/root.yaml.*denied/);
});

test('workspace lookup is an injected acquisition policy, does not read configuration',async()=>{
    const root=resolve('workspace'), child=join(root,'modules','src');
    const dirs=new Set([child,join(root,'.laoban')]);
    const files={paths:require('@laoban/filesystem-local').nativePathOperations,canonicalPath:async p=>p,pathIdentity:p=>p,inspect:async p=>dirs.has(p)?'directory':undefined,readBytes:async()=>{throw Error('must not read')}};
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

test('extension selection uses the injected codecs and preserves the YAML fallback',()=>{
    const calls=[];
    const codec=name=>({parse:(file,input)=>{calls.push([name,file]);return {value:new TextDecoder().decode(input)};}});
    const formats=new Map([['json',codec('json')],['yaml',codec('yaml')],['third',codec('third')]]);
    for(const file of ['a.JSON','a.YML','a','a.unknown','a.THIRD'])
        assert.equal(valueOrThrow(decodeDocument(testPaths,file,bytes('sentinel'),formats)),'sentinel');
    assert.deepEqual(calls,[['json','a.JSON'],['yaml','a.YML'],['yaml','a'],['yaml','a.unknown'],['third','a.THIRD']]);
    failed(decodeDocument(testPaths,'a.unknown',bytes('sentinel'),new Map()),/no structured file format/);
});

test('codec selection observes the supplied filesystem extension rules for hidden files and dotted directories',()=>{
    const codec=name=>({parse:()=>({value:name}),serialise:()=>({value:bytes(name)})});
    const formats=new Map([['json',codec('json')],['yaml',codec('yaml')]]);
    const file='C:\\dir.with.dot\\.json';
    assert.equal(valueOrThrow(decodeDocument(nodePaths.win32,file,bytes(''),formats)),'yaml');
    assert.equal(valueOrThrow(decodeDocument(nodePaths.posix,file,bytes(''),formats)),'json');
    assert.equal(valueOrThrow(decodeDocument(nodePaths.win32,'C:\\dir.with.dot\\file.JSON',bytes(''),formats)),'json');
    assert.equal(valueOrThrow(decodeDocument(nodePaths.posix,'/dir.with.dot/file',bytes(''),formats)),'yaml');
});
