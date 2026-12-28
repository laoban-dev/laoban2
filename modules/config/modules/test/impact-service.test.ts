import {test} from 'node:test';
import assert from 'node:assert/strict';
import * as path from 'node:path';
import {value,valueOrThrow,errors} from '@laoban/errors';
import {parseModule,ownedModules,createImpactService,revisionSnapshot,moduleImpact,buildModuleGraph,compareImpact} from '../src';
import type {ProjectSnapshot} from '../src';
import {newInMemoryProfiling,noProfiling} from '@laoban/observability';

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
    assert.deepEqual(Object.keys(evidence).sort(),['after','before','impact','paths','version']);
    assert.equal(evidence.version,2);
    assert.deepEqual(valueOrThrow(moduleImpact(paths,root,old,{kind:'paths',baseline:'last-commit',paths:['a/source.ts']})).affected,['a','c']);
});
test('ownership move and unowned paths conservatively widen, missing graph is explicitly unknown',async()=>{
    const moved=ownedModules(root,identity,[mod('renamed',[],[],'a'),mod('z')]);
    const service=createImpactService(paths,{modules:async(_,s)=>value(s===before?old:moved),paths:async()=>value(['a/module.laoban.yaml','unknown'])});
    const e=await service(root,before,after);
    assert.deepEqual(e.impact,{kind:'known',value:{changed:['a','renamed'],affected:['a','c','d','peer','renamed','z'],fullValidation:true}});
    const missing=await createImpactService(paths,{modules:async(_,s)=>s===before?errors('historical unavailable'):value(next),paths:async()=>value([])})(root,before,after);
    assert.deepEqual(missing.impact,{kind:'missing',reasons:['historical unavailable']});
    assert.deepEqual(missing.paths,{kind:'known',value:[]});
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

test('comparison validates each original graph exactly once, and ripples through both historical revisions',()=>{
    let reads=0;
    const counted=(members:typeof old)=>members.map(owned=>{
        const module=owned.module;
        return {...owned,module:{...module,get dependencies(){reads++;return module.dependencies;}}};
    });
    const previous=counted(old),following=counted(next);
    valueOrThrow(buildModuleGraph(paths,previous));valueOrThrow(buildModuleGraph(paths,following));
    const singleBuildPerRevision=reads;assert.ok(singleBuildPerRevision>0);reads=0;
    const evidence=compareImpact(paths,root,before,after,value(previous),value(following),value(['a/source.ts']));
    assert.deepEqual(evidence.impact,{kind:'known',value:{changed:['a'],affected:['a','c','d','peer'],fullValidation:false}});
    assert.equal(reads,singleBuildPerRevision);
    assert.ok(!('beforeGraph' in evidence)&&!('afterGraph' in evidence));
});

test('historical graph validation still fails for empty changes or full validation, including both sides',()=>{
    const broken=ownedModules(root,identity,[mod('bad',['missing'])]);
    const duplicate=ownedModules(root,identity,[mod('a'),mod('a',[],[],'duplicate')]);
    for(const changedPaths of [[],['.laoban/laoban.yaml'],['bad/source.ts']]){
        const result=compareImpact(paths,root,before,after,value(broken),value(duplicate),value(changedPaths));
        assert.equal(result.impact.kind,'missing');
        if(result.impact.kind==='missing'){
            assert.match(result.impact.reasons.join(' '),/Unknown dependency/);
            assert.match(result.impact.reasons.join(' '),/Duplicate module/);
        }
    }
});

test('impact profiles acquisition, graph construction and ripple without changing receipts or acquiring twice',async()=>{
    const {profiling,snapshot}=newInMemoryProfiling();
    let ticks=0,modules=0,changes=0;
    const observation={clock:{currentTime:()=>new Date(0),monotonicNanoseconds:()=>++ticks},profiling:(system:string)=>{
        assert.equal(system,'impact');return profiling;
    }};
    const service=createImpactService(paths,{modules:async(_,s)=>{modules++;return value(s===before?old:next);},
        paths:async()=>{changes++;return value(['a/source.ts']);}});
    const profiled=await service(root,before,after,observation);
    assert.equal(modules,2);assert.equal(changes,1);
    const samples=snapshot();
    assert.deepEqual([...samples].map(([name,values])=>[name,values.length]).sort(),[
        ['impact.acquire',1],['impact.acquire.after',1],['impact.acquire.before',1],['impact.acquire.paths',1],['impact.compare',1],
        ['impact.graph.construct',2],['impact.graph.ripple',2],['impact.total',1]
    ]);
    assert.ok([...samples.values()].flat().every(n=>n>0));
    const disabled={...observation,profiling:()=>noProfiling,clock:{...observation.clock,monotonicNanoseconds:()=>{throw Error('disabled clock');}}};
    assert.deepEqual(await service(root,before,after,disabled),profiled);
    assert.deepEqual(snapshot(),samples);
    assert.equal(modules,4);assert.equal(changes,2);
});

test('failed acquisition still reports elapsed time but never invents a ripple calculation',async()=>{
    const {profiling,snapshot}=newInMemoryProfiling();
    let ticks=0;
    const observation={clock:{currentTime:()=>new Date(0),monotonicNanoseconds:()=>++ticks},profiling:()=>profiling};
    const service=createImpactService(paths,{modules:async(_,s)=>{if(s===before)throw Error('missing');return value(next);},paths:async()=>value([])});
    const result=await service(root,before,after,observation);
    assert.equal(result.impact.kind,'missing');
    assert.equal(snapshot().get('impact.acquire.before')?.length,1);
    assert.equal(snapshot().get('impact.graph.construct')?.length,1);
    assert.equal(snapshot().has('impact.graph.ripple'),false);
    assert.equal(snapshot().get('impact.total')?.length,1);
});
