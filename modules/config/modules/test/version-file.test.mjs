import * as nodePaths from 'node:path';
const testPaths={...nodePaths,windowsIsAbsolute:nodePaths.win32.isAbsolute};
import {createRequire as requireFormats} from 'node:module';
const testFormats=requireFormats(import.meta.url)('@laoban/config-discovery').standardFileFormats(requireFormats(import.meta.url)('@laoban/yaml-format').yamlFileFormat);
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {join} from 'node:path';
const {readVersionSnapshot,readProjectVersion,encodeVersionState}=createRequire(import.meta.url)('../src/version-file');
const root=join(process.cwd(),'version-fixture'),file=join(root,'.laoban','version.yaml');
const port=(text,kind='file')=>{
    const bytes=new TextEncoder().encode(text);
    const inspected=[];
    return {inspected,bytes,files:{paths:testPaths,inspectEntry:async p=>{inspected.push(p);return p===file?kind:undefined;},
        inspect:async()=>{throw Error('Use non-following inspection');},readBytes:async p=>{assert.equal(p,file);return bytes;}}};
};
test('strict version acquisition: only YAML is inspected, valid state and exact snapshot are returned',async()=>{
    const {files,bytes,inspected}=port('version: 2.0.0-beta.2\nalpha: 5\nbeta: 2\nrc: 1\n');
    const result=await readVersionSnapshot(files,root,testFormats);assert.deepEqual(inspected,[file]);
    assert.deepEqual(result.value.state,{version:'2.0.0-beta.2',alpha:5,beta:2,rc:1});
    assert.deepEqual(result.value.bytes,bytes);assert.notEqual(result.value.bytes,bytes);
    assert.equal((await readProjectVersion(files,root,testFormats)).value,'2.0.0-beta.2');
    const missing={...files,inspectEntry:async p=>{assert.equal(p,file);return undefined;}};
    assert.equal((await readVersionSnapshot(missing,root,testFormats)).value,undefined);
});
test('version acquisition rejects malformed YAML, inconsistent counters, links and folders',async()=>{
    for(const text of ['version: 2.0.0\nalpha: 0\nalpha: 1\nbeta: 0\nrc: 0\n','version: invalid\nalpha: 0\nbeta: 0\nrc: 0\n','version: 2.0.0-alpha.3\nalpha: 2\nbeta: 0\nrc: 0\n','version: 2.0.0\nalpha: 0\nbeta: 0\n']){
        const result=await readVersionSnapshot(port(text).files,root,testFormats);
        assert.ok(result.errors,text);assert.match(result.errors.join(' '),/version\.yaml/);
    }
    for(const kind of ['directory','symlink','other'])assert.ok((await readVersionSnapshot(port('',kind).files,root,testFormats)).errors);
});

test('version state encoding preserves the legacy bytes and delegates to the registry',()=>{
    const state={version:'1.0.0-beta.2',alpha:3,beta:2,rc:0};
    assert.equal(new TextDecoder().decode(encodeVersionState(testPaths,state,testFormats).value),'version: "1.0.0-beta.2"\nalpha: 3\nbeta: 2\nrc: 0\n');
    const formats=new Map([['yaml',{serialise:doc=>({value:new TextEncoder().encode(JSON.stringify(doc))})}]]);
    assert.deepEqual(JSON.parse(new TextDecoder().decode(encodeVersionState(testPaths,state,formats).value)),state);
});
