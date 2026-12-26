import {test} from 'node:test';
import assert from 'node:assert/strict';
import {isValue,valueOrThrow} from '@laoban/errors';
import {typescriptComplexity,typescriptComplexityCategory} from '../src';

const analyse=(text:string,file='src/example.ts')=>valueOrThrow(typescriptComplexity.source({file,text}));

test('counts tokens on physical lines, actual branches and nearest enclosing functions',()=>{
    const result=analyse([
        '// if (fake) {}',
        '/** switch (fake) {} */',
        'function outer(x: boolean) {',
        '  if (x) return 1;',
        '  // not code',
        '  const nested = () => {',
        '    switch (x) { case true: return 1; }',
        '    if (x) return 2;',
        '  };',
        '  if (x) return nested(); else if (!x) return 3;',
        '  return "if switch";',
        '}',
        '',
        'if (true) outer(true);'
    ].join('\r\n'));
    assert.equal(result.lines,10);
    assert.equal(result.ifStatements,5);
    assert.equal(result.switchStatements,1);
    assert.deepEqual(result.functions.map(f=>[f.name,f.line,f.endLine,f.lines,f.ifStatements,f.switchStatements]),[
        ['outer',3,12,9,3,0],['nested',6,9,4,1,1]
    ]);
    assert.deepEqual(result.branches.map(b=>[b.kind,b.line,b.functionIndex]),[
        ['if',4,0],['switch',7,1],['if',8,1],['if',10,0],['if',10,0],['if',14,undefined]
    ]);
});

test('React candidates have their own JSX return; callbacks and ordinary capitalised functions do not',()=>{
    const result=analyse([
        'const Panel = () => (<div />);',
        'function App() { return true ? <Panel /> : null; }',
        'function Utility() { const helper = () => <div />; return 1; }',
        'const helper = () => <div />;',
        'export default function () { return <App />; }',
        'declare function noBody(): number;'
    ].join('\n'),'src/example.tsx');
    assert.deepEqual(result.functions.map(f=>[f.name,f.react,f.lines]),[
        ['Panel',true,1],['App',true,1],['Utility',false,1],['helper',false,1],['helper',false,1],['<default>',true,1]
    ]);
});

test('handles regex, multiline strings, comments, methods and syntax errors',()=>{
    const result=analyse(['const regex = /if|switch/;',
        'const text = `hello','', 'world`;', '/* comment','still a comment */',
        'class X { method() { if (true) return 1; } }'].join('\n'),'example.js');
    assert.equal(result.lines,4);
    assert.equal(result.ifStatements,1);
    assert.deepEqual(result.functions.map(f=>f.name),['method']);
    assert.equal(isValue(typescriptComplexity.source({file:'bad.ts',text:'function {'})),false);
});

test('source categories distinguish authored tests/support from excluded data and generated output',()=>{
    for(const file of ['src/main.ts','scripts/demo.cjs','src/Panel.tsx'])assert.equal(typescriptComplexityCategory(file),'production',file);
    for(const file of ['test/a.ts','src/a.spec.ts','tests/a.mjs','test-support/run.cjs','src/__tests__/a.tsx'])assert.equal(typescriptComplexityCategory(file),'test',file);
    for(const file of ['test/fixtures/input.ts','src/__fixtures__/example.js','dist/a.js','generated/a.ts',
        'node_modules/a/b.js','coverage/a.js','src/a.d.ts','src/a.d.mts','README.md'])assert.equal(typescriptComplexityCategory(file),undefined,file);
});
