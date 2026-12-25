import * as nodePaths from 'node:path';
const testPaths={...nodePaths,windowsIsAbsolute:nodePaths.win32.isAbsolute};
import {createRequire} from 'node:module';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {resolve,join} from 'node:path';
const require=createRequire(import.meta.url);
const {moduleImpact,parseModule,ownedModules}=require('../src/index');
const {valueOrThrow:ok}=require('@laoban/errors');
const root=resolve('fixture');
const identity={name:'fixture',description:null,directory:root};
const module=(name,links=[],devLinks=[],peerLinks=[],dir=name)=>ok(parseModule(dir+'/module.laoban.yaml',{name,links,devLinks,peerLinks}));
const members=ownedModules(root,identity,[
    module('base'),module('changed',['base']),module('consumer',[],['changed']),
    module('other',['base']),module('peer',[],[],['changed']),module('nested',[],[],[],'changed/nested')
]);
const impact=(...paths)=>ok(moduleImpact(testPaths,root,members,{kind:'paths',baseline:'working-tree',paths}));
test('ripple follows links and devLinks downstream only; excludes unchanged prerequisites, unrelated consumers and peer links',()=>{
    assert.deepEqual(impact('changed/src/a.ts'),{changed:['changed'],affected:['changed','consumer'],reason:'working-tree'});
    assert.deepEqual(impact('base/src/a.ts').affected,['base','changed','consumer','other']);
    assert.deepEqual(impact('consumer/src/a.ts').affected,['consumer']);
    assert.deepEqual(impact('changed/nested/a.ts').affected,['nested']);
    assert.deepEqual(impact().affected,[]);
    assert.deepEqual(impact('changed/src/a.ts','other/a.ts','changed/src/a.ts').affected,['changed','consumer','other']);
});
test('shared, removed, unowned or prefix-neighbour inputs conservatively validate all',()=>{
    for(const file of ['.laoban/anything.yaml','pnpm-lock.yaml','tsconfig.json','deleted/module.laoban.yaml','changedish/a.ts','../outside']){
        const result=impact(file);
        assert.equal(result.affected.length,members.length,file);
        assert.equal(result.fullValidation,true,file);
        assert.deepEqual(result.changed,[],file);
    }
    assert.equal(impact('.laoban/anything.yaml').reason,'Shared input: .laoban/anything.yaml');
    assert.equal(impact('deleted/module.laoban.yaml').reason,'Removed module marker: deleted/module.laoban.yaml');
    const unknown=ok(moduleImpact(testPaths,root,members,{kind:'all',reason:'no baseline'}));
    assert.equal(unknown.affected.length,members.length);
    assert.equal(unknown.fullValidation,true);
    assert.equal(unknown.changed,null);
    for(const paths of [['.laoban/config.yaml','changed/src/a.ts'],['changed/src/a.ts','.laoban/config.yaml']]){
        const result=impact(...paths);
        assert.deepEqual(result.changed,['changed']);
        assert.equal(result.affected.length,members.length);
    }
});
test('cycles terminate; union and idempotence of impact selection',()=>{
    const cyclic=ownedModules(root,identity,[module('a',['b']),module('b',['a']),module('c',['b']),module('d')]);
    const run=paths=>ok(moduleImpact(testPaths,root,cyclic,{kind:'paths',baseline:'last-commit',paths})).affected;
    assert.deepEqual(run(['a/x']),['a','b','c']);
    for(const a of ['a/x','b/x','c/x','d/x'])for(const b of ['a/x','b/x','c/x','d/x']){
        assert.deepEqual(run([a,b]),[...new Set([...run([a]),...run([b])])].sort());
        assert.deepEqual(run([a,a]),run([a]));
    }
});
