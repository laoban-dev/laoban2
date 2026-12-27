import {test} from 'node:test';
import assert from 'node:assert/strict';
import * as path from 'node:path';
import {value,valueOrThrow,errors} from '@laoban/errors';
import {parseModule,ownedModules,createImpactService,revisionSnapshot,moduleImpact} from '../src';
import type {ProjectSnapshot} from '../src';

const paths={...path,windowsIsAbsolute:path.win32.isAbsolute};
const root=path.resolve('fixture'),identity={name:'fixture',description:null,directory:root};
const mod=(name:string,links:string[]=[],peerLinks:string[]=[],directory=name)=>valueOrThrow(parseModule(directory+'/module.laoban.yaml',{name,links,peerLinks}));
const before=revisionSnapshot('a'.repeat(40)),after=revisionSnapshot('b'.repeat(40));
const old=ownedModules(root,identity,[mod('a'),mod('c',['a']),mod('d'),mod('peer',[],['a'])]);
const next=ownedModules(root,identity,[mod('a'),mod('c'),mod('d',['a']),mod('peer',[],['a'])]);
test('uses both revision graphs, including peers for attribution, without changing make',async()=>{
    const service=createImpactService(paths,{modules:async(_,s)=>value(s===before?old:next),paths:async()=>value(['a/source.ts','c/module.laoban.yaml','d/module.laoban.yaml'])});
    const evidence=await service(root,before,after);
    assert.deepEqual(evidence.impact,{kind:'known',value:{changed:['a','c','d'],affected:['a','c','d','peer'],fullValidation:false}});
    assert.equal(evidence.beforeGraph.kind,'known');assert.equal(evidence.afterGraph.kind,'known');
    assert.deepEqual(valueOrThrow(moduleImpact(paths,root,old,{kind:'paths',baseline:'last-commit',paths:['a/source.ts']})).affected,['a','c']);
});
test('ownership move and unowned paths conservatively widen, missing graph is explicitly unknown',async()=>{
    const moved=ownedModules(root,identity,[mod('renamed',[],[],'a'),mod('z')]);
    const service=createImpactService(paths,{modules:async(_,s)=>value(s===before?old:moved),paths:async()=>value(['a/module.laoban.yaml','unknown'])});
    const e=await service(root,before,after);
    assert.deepEqual(e.impact,{kind:'known',value:{changed:['a','renamed'],affected:['a','c','d','peer','renamed','z'],fullValidation:true}});
    const missing=await createImpactService(paths,{modules:async(_,s)=>s===before?errors('historical unavailable'):value(next),paths:async()=>value([])})(root,before,after);
    assert.deepEqual(missing.impact,{kind:'missing',reasons:['historical unavailable']});
    assert.equal(missing.afterGraph.kind,'known');
});
test('working-tree comparisons are acquired afresh, including failed acquisition',async()=>{
    const work:ProjectSnapshot={kind:'working-tree'};
    let calls=0;
    const service=createImpactService(paths,{modules:async(_,s)=>value(s===before?old:next),paths:async()=>{calls++;return value(calls===1?['a/x']:['c/x']);}});
    assert.notDeepEqual((await service(root,before,work)).impact,(await service(root,before,work)).impact);
    assert.equal(calls,2);
    const unavailable=await createImpactService(paths,{modules:async()=>value(old),paths:async()=>{throw Error('no git');}})(root,before,work);
    assert.equal(unavailable.impact.kind,'missing');
});
