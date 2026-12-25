import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
const {nonRegistryDependencySource}=require('../src/migration-package-compatibility');

test('classifies common npm source declarations without treating workspace links, registry aliases or template expressions as incompatibilities',()=>{
    for(const spec of ['^1.2.3','~3','1.2.3-beta.1','latest','next','*','  ^2 ','npm:@scope/other@^1','workspace:*','workspace:../other','catalog:','catalog:dev','${properties.xlsx}'])
        assert.equal(nonRegistryDependencySource(spec),undefined,spec);
    for(const [spec,kind] of Object.entries({
        'https://cdn.example.org/file.tgz':'url','http://example.org/a':'url','git+https://github.com/a/b.git#main':'git',
        'git+ssh://git@github.com/a/b.git':'git','git@github.com:a/b.git':'git','github:a/b':'git','a/b#v1':'git',
        'gitlab:a/b':'git','bitbucket:a/b':'git','file:../a':'local','link:../a':'local','portal:../a':'local',
        '../a':'local','C:\\a':'local','./a.tgz':'local','patch:foo':'unsupported-protocol'}))
        assert.equal(nonRegistryDependencySource(spec),kind,spec);
});
