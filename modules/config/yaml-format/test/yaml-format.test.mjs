import * as nodePaths from 'node:path';
const testPaths={...nodePaths,windowsIsAbsolute:nodePaths.win32.isAbsolute};
import {createRequire} from 'node:module';
import {test} from 'node:test';
import assert from 'node:assert/strict';
const require=createRequire(import.meta.url);
const {yamlFileFormat}=require('../src');
const {decodeDocument,standardFileFormats}=require('@laoban/config-discovery');
const {valueOrThrow}=require('@laoban/errors');
const testFormats=standardFileFormats(yamlFileFormat);
const bytes=text=>new TextEncoder().encode(text);
const decode=(file,text)=>decodeDocument(testPaths,file,bytes(text),testFormats);
const failed=(result,pattern)=>assert.match(result.errors?.join('\n')??'',pattern);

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
    failed(decodeDocument(testPaths,'bad.yaml',new Uint8Array([0xff]),testFormats),/bad.yaml/);
    failed(decode('bad.json','1e999'),/bad.json/);
    const recursive=decode('good.yaml','x: &a {enabled: true}\ny: *a');
    assert.deepEqual(valueOrThrow(recursive),{x:{enabled:true},y:{enabled:true}});
});

test('standard format codecs retain exact legacy bytes, strict decoding and fresh registries',()=>{
    const {stringify}=require('yaml');
    const registry=standardFileFormats(yamlFileFormat), document={name:'demo',enabled:false,items:[1,null,'two']};
    assert.deepEqual([...registry.keys()],['json','yaml']);
    for(const [name,codec] of registry){
        const oldBytes=bytes(name==='json'?JSON.stringify(document,null,2)+'\n':stringify(document));
        assert.deepEqual(valueOrThrow(codec.serialise(document)),oldBytes);
        assert.deepEqual(codec.parse('wrong.extension.'+name,oldBytes),decodeDocument(testPaths,'wrong.extension.'+name,oldBytes,testFormats));
        for(const bad of [bytes('name: ['),bytes('name: a\nname: b'),new Uint8Array([255])])
            assert.deepEqual(codec.parse('wrong.extension.'+name,bad),decodeDocument(testPaths,'wrong.extension.'+name,bad,testFormats));
    }
    registry.delete('json');
    assert.ok(standardFileFormats(yamlFileFormat).has('json'));
});

test('quote-string options and scoped YAML edits retain legacy bytes, comments and unrelated fields',()=>{
    const {stringify}=require('yaml');
    const {editDocumentFields}=require('@laoban/config-discovery');
    const doc={name:'01',truth:'true',nested:{a:'hello'},items:['a','b'],unicode:'世界'};
    assert.deepEqual(valueOrThrow(yamlFileFormat.serialise(doc,{quoteStrings:true})),
        bytes(stringify(doc,{defaultStringType:'QUOTE_DOUBLE',defaultKeyType:'PLAIN',lineWidth:0})));
    const original='# Quality policy\narchitecture:\n  hexagonal:\n    enforcement: ratchet # preserve\n    values:\n      core: 4\n  components:\n    enforcement: gate\n';
    const edited=valueOrThrow(editDocumentFields(testPaths,'metrics.yaml',bytes(original),
        [{path:['architecture','hexagonal','values','core'],value:2}],testFormats));
    assert.equal(new TextDecoder().decode(edited),original.replace('core: 4','core: 2'));
    assert.deepEqual(valueOrThrow(yamlFileFormat.parse('metrics.yaml',edited)),{
        architecture:{hexagonal:{enforcement:'ratchet',values:{core:2}},components:{enforcement:'gate'}}
    });
    failed(editDocumentFields(testPaths,'bad.yaml',bytes('x: ['),[{path:['a'],value:1}],testFormats),/bad.yaml/);
});
