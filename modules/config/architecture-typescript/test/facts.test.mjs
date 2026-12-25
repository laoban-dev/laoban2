import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
const {typescriptDependencies,typescriptSource,typescriptSourceFile}=require('../src');
const module=authored=>({name:'a',file:'a/module.laoban.yaml',directory:'a',component:null,language:'typescript',links:[],authored});

test('authored production and peer fields acquired; ignored dev map and generated package.json',()=>{
    assert.deepEqual(typescriptDependencies(module({contributions:{'package.json':{
        dependencies:{yaml:'2.8.2'},peerDependencies:{react:'^19'},devDependencies:{jest:42}
    }}})).value,[{name:'yaml',scope:'production'},{name:'react',scope:'peer'}]);
    assert.deepEqual(typescriptDependencies(module({})).value,[]);
    assert.ok(typescriptDependencies(module({contributions:{'package.json':{dependencies:['x']}}})).errors);
    assert.ok(typescriptDependencies(module({contributions:{'package.json':{dependencies:{x:42}}}})).errors);
});
test('AST finds classes and implementation inheritance, not interfaces, comments or strings',()=>{
    const text='// class Fake extends Bad {}\nconst word = "class NotReal {}";\ninterface A extends B {}\nexport class Real extends Base {}\nconst ctor = class Named {};\nconst anonymous=class {};';
    const r=typescriptSource({file:'a/src/x.ts',text}).value;
    assert.deepEqual(r.classes.map(c=>[c.name,c.line,c.extendsImplementation]),[['Real',4,true],['Named',5,false],[null,6,false]]);
    assert.ok(typescriptSource({file:'a/src/x.ts',text:'class {'}).errors);
});
test('imports use actual package identities and include literal type imports, require and dynamic import',()=>{
    const text='import x from "@scope/thing/local";\nexport * from "yaml";\nimport fs = require("node:fs");\nconst path = require("path");\nconst p=import("foo/sub");\ntype T=import("bar").T;\nimport "./relative";\n// import "no";';
    assert.deepEqual(typescriptSource({file:'x.ts',text}).value.imports.map(v=>[v.name,v.builtin]),[
        ['@scope/thing',false],['yaml',false],['node:fs',true],['path',true],['foo',false],['bar',false]]);
});
test('source-file scope excludes development and generated sources',()=>{
    for(const path of ['src/index.ts','src/Component.tsx','lib/source.mjs','src/index.cts'])assert.ok(typescriptSourceFile(path),path);
    for(const path of ['test/test.ts','src/a.spec.ts','src/a.test.mjs','test-support/util.ts','dist/x.js','src/x.d.ts','node_modules/foo/index.ts','package.json'])assert.equal(typescriptSourceFile(path),false,path);
});
