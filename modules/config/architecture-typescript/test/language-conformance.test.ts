import {test} from 'node:test';
import assert from 'node:assert/strict';
import {typescriptNonConformingSourceFile,typescriptSourceFile} from '../src';

test('JavaScript is non-conforming in TypeScript modules, including development and tooling code',()=>{
    for(const file of ['src/a.js','src/a.jsx','test/a.test.mjs','tests/a.spec.cjs','test-support/util.cjs',
        'src/a.test.js','__tests__/a.mjs','scripts/pack.mjs','tool.CJS','fixtures/runtime.js']){
        assert.equal(typescriptNonConformingSourceFile(file),true,file);
    }
    // The existing production-only rules must not start analysing development code.
    for(const file of ['test/a.test.mjs','tests/a.spec.cjs','test-support/util.cjs','src/a.test.js','__tests__/a.mjs']){
        assert.equal(typescriptSourceFile(file),false,file);
    }
});

test('typed sources, non-code data, dependencies, generated output and explicit fixture data conform',()=>{
    for(const file of ['src/a.ts','src/a.tsx','test/a.test.mts','test-support/util.cts','scripts/tool.ts',
        'src/types.d.ts','readme.md','package.json','data.yaml','node_modules/a/x.js','dist/a.js','coverage/x.js',
        'vendor/a.js','vendored/a.js','test/fixtures/sample.js','tests/fixtures/sample.cjs','__tests__/fixtures/sample.mjs',
        'test-support/fixtures/sample.jsx','test/__fixtures__/sample.js','.git/hooks/a.js']){
        assert.equal(typescriptNonConformingSourceFile(file),false,file);
    }
});
