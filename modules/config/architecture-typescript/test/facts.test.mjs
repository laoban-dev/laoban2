import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
const {typescriptDependencies,typescriptSource,typescriptSourceFile}=require('../src');
const module=authored=>({name:'a',file:'a/module.laoban.yaml',directory:'a',component:null,language:'typescript',links:[],authored});

test('the compiler source analyser loads only when source facts are requested',()=>{
    const source=require.resolve('../src/source');
    assert.equal(require.cache[source],undefined);
    assert.equal(typescriptSourceFile('src/index.ts'),true);
    assert.deepEqual(typescriptDependencies(module({})).value,[]);
    assert.equal(require.cache[source],undefined);
    assert.deepEqual(typescriptSource({file:'src/x.ts',text:'const x=1;'}).value,{classes:[],imports:[],globals:[]});
    assert.ok(require.cache[source]);
});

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

test('Node globals are acquired once per name per source at the first reference',()=>{
    const text=[
        '// process and Buffer in comments do not count',
        'const word = "process Buffer NodeJS";',
        'const cwd = process.cwd();',
        'process.exitCode = 1;',
        'const bytes = Buffer.from("abc");',
        'const props = {process};',
        'const f = __filename; const d = __dirname;',
        'const m = require("node:fs"); module.exports = m; exports.x = m;',
        'setImmediate(() => {}); clearImmediate(1);',
        'type Timer = NodeJS.Timeout;',
        'const alias = global;'
    ].join('\n');
    const result=typescriptSource({file:'a/src/index.ts',text}).value;
    assert.deepEqual(result.globals.map(g=>[g.name,g.line]),[
        ['process',3],['Buffer',5],['__filename',7],['__dirname',7],
        ['require',8],['module',8],['exports',8],['setImmediate',9],['clearImmediate',9],
        ['NodeJS',10],['global',11]
    ]);
    assert.ok(result.globals.every(g=>g.file==='a/src/index.ts'));
    assert.deepEqual(result.imports.map(i=>i.name),['node:fs']);
});
test('member names, labels, local declarations and standard APIs are not Node globals',()=>{
    const text=[
        'import {Buffer} from "node:buffer";',
        'const process = {cwd: () => "local"};',
        'let module = 0; function f(require, exports) {return [require, exports];}',
        'const x = {process, Buffer, module, global: 1, __dirname: 1, NodeJS: 1};',
        'const {process: p, Buffer: b} = x;',
        'const {global} = x;',
        'const read = () => x.__dirname + x.Buffer;',
        'function shadow(globalThis, global, Buffer, process){return [globalThis.process,global.Buffer,Buffer,process];}',
        'function local() { const setImmediate = () => 1; return setImmediate(); }',
        'interface Terms { Buffer: string; NodeJS: string; process(): string }',
        'const event = { process() { return 1; } };',
        'process: for (;;) { break process; }',
        'const view = <div process="x" Buffer="y"/>;',
        'console.log(TextEncoder, TextDecoder, URL, fetch, globalThis.Math, setTimeout);'
    ].join('\n');
    const result=typescriptSource({file:'a/src/index.tsx',text}).value;
    assert.deepEqual(result.globals,[]);
    assert.deepEqual(result.imports.map(i=>i.name),['node:buffer']);
});
test('local scope does not mask a later global, and shorthand uses the value rather than the property symbol',()=>{
    const text='function f(process){ return {process}; }\nconst x={process};\nfunction g(){ let Buffer=1; return Buffer; }\nconst b=Buffer.from("x");';
    assert.deepEqual(typescriptSource({file:'a.ts',text}).value.globals.map(g=>[g.name,g.line]),[['process',2],['Buffer',4]]);
});
test('literal global access and destructuring report the technology; local receiver does not',()=>{
    const text=[
        'const p = globalThis.process;',
        'const b = globalThis["Buffer"];',
        'const {__dirname: folder, __filename} = globalThis;',
        'type X = typeof globalThis.setImmediate;',
        'function shadow(globalThis) { const {require} = globalThis; return globalThis.module; }',
        'const r = global.require;'
    ].join('\n');
    assert.deepEqual(typescriptSource({file:'a.ts',text}).value.globals.map(g=>[g.name,g.line]),[
        ['process',1],['Buffer',2],['__dirname',3],['__filename',3],['setImmediate',4],['require',6],['global',6]
    ]);
});
test('CommonJS synthetic exports are not mistaken for local declarations in JS',()=>{
    for(const file of ['a.js','a.cjs','a.mjs']){
        const text='module.exports = require("fs");\nexports.x = Buffer.from("x");';
        assert.deepEqual(typescriptSource({file,text}).value.globals.map(g=>g.name),['module','require','exports','Buffer'],file);
    }
});
test('type and escaped references are recognised, local type declarations are not',()=>{
    const text='type Timer=NodeJS.Timeout;\nlet b: Buffer;\nconst p=pr\\u006fcess.cwd();\nfunction f(){type NodeJS={x:number}; let x: NodeJS; return x;}';
    assert.deepEqual(typescriptSource({file:'a.ts',text}).value.globals.map(g=>[g.name,g.line]),[
        ['NodeJS',1],['Buffer',2],['process',3]
    ]);
});
