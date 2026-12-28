import {test} from 'node:test';
import assert from 'node:assert/strict';
import {loadLegacyProjectConfiguration,verifyLegacyProjectSources} from '../src/migration-project-source';
import {inventoryFixture,root,paths} from '../test-support/migration-inventory-fixture';

const load=(f:ReturnType<typeof inventoryFixture>,resources:ReadonlyMap<string,string>=new Map())=>
    loadLegacyProjectConfiguration(f.files,paths,f.formats,root,resources);

test('effective configuration merges every authored inheritance edge but reads each local source once',async()=>{
    const f=inventoryFixture();
    f.doc('laoban.json',{parents:['parents/left.json','parents/right.json','parents/left.json'],properties:{own:3,deep:{r:3},arr:['root']}});
    f.doc('parents/base.json',{properties:{winner:'base',deep:{b:1},arr:['base']}});
    f.doc('parents/left.json',{parents:['base.json'],properties:{winner:'left',deep:{l:2},arr:['left']}});
    f.doc('parents/right.json',{parents:['base.json'],properties:{right:true,arr:['right']}});
    const result=await load(f);
    assert.deepEqual(result.document,{properties:{winner:'left',deep:{b:1,l:2,r:3},arr:['base','left','base','right','base','left','root'],right:true,own:3}});
    const nativeNames=['laoban.json','parents/left.json','parents/base.json','parents/right.json'];
    assert.deepEqual(f.reads,nativeNames.map(n=>root+'/'+n));
    assert.deepEqual([...result.localSources.keys()],nativeNames);
    assert.equal(new TextDecoder().decode(result.localSources.get('parents/base.json')),JSON.stringify({properties:{winner:'base',deep:{b:1},arr:['base']}}));
    assert.deepEqual(f.listed,[]);
    await verifyLegacyProjectSources(f.files,paths,root,result.localSources);
    assert.deepEqual(f.reads,[...nativeNames,...nativeNames].map(n=>root+'/'+n));
});

test('bundled inheritance uses virtual identities, merges in place and never reads a native resource',async()=>{
    const resources=new Map([
        ['config/base.json',JSON.stringify({parents:['../shared.json'],properties:{winner:'bundle',arr:['bundle']}})],
        ['shared.json',JSON.stringify({properties:{winner:'shared',arr:['shared']}})]
    ]);
    const f=inventoryFixture(resources);
    f.doc('laoban.json',{parents:['local.json','@laoban@/config/base.json','@laoban@/shared.json'],properties:{own:true}});
    f.doc('local.json',{properties:{winner:'native',arr:['native']}});
    f.doc('@laoban@/shared.json',{unexpected:'native'});
    const result=await load(f,resources);
    assert.deepEqual(result.document,{properties:{winner:'shared',arr:['native','shared','bundle','shared'],own:true}});
    assert.deepEqual(f.reads,[root+'/laoban.json',root+'/local.json']);
    assert.deepEqual([...result.localSources.keys()],['laoban.json','local.json']);
});

test('cycle errors and missing bundle are detected before any unrelated parents are read',async()=>{
    const f=inventoryFixture();
    f.doc('laoban.json',{parents:['a.json','unused.json']});f.doc('a.json',{parents:['laoban.json']});
    await assert.rejects(load(f),{message:'Legacy configuration parent cycle: laoban.json'});
    assert.deepEqual(f.reads,[root+'/laoban.json',root+'/a.json']);
    const resources=new Map([['config/a.json',JSON.stringify({parents:['b.json']})],['config/b.json',JSON.stringify({parents:['a.json']})]]);
    f.doc('laoban.json',{parents:['@laoban@/config/a.json']});
    await assert.rejects(load(f,resources),{message:'Legacy configuration parent cycle: @laoban@/config/a.json'});
    f.doc('laoban.json',{parents:['@laoban@/missing.json']});f.doc('@laoban@/missing.json',{});
    await assert.rejects(load(f),{message:'Missing bundled configuration: @laoban@/missing.json'});
    assert.ok(!f.reads.includes(root+'/@laoban@/missing.json'));
});

test('local relative paths, external references, bundle traversal and linked ancestors retain original guards',async()=>{
    for(const [ref,message] of [
        ['/repo/inside.json','External configuration reference: /repo/inside.json'],
        ['https://example.invalid/config.json','External configuration reference: https://example.invalid/config.json'],
        ['../outside.json','Unsafe portable relative path: ../outside.json'],
        ['@laoban@/../outside.json','Unsafe bundled configuration reference: @laoban@/../outside.json'],
        ['linked/config.json','Missing or nonordinary configuration input: linked/config.json'],
        ['missing/config.json','Missing or nonordinary configuration input: missing/config.json']
    ] as const){
        const f=inventoryFixture();
        f.doc('laoban.json',{parents:[ref]});f.doc('linked/config.json',{});f.put('linked','symlink');
        await assert.rejects(load(f),{message});
        assert.deepEqual(f.reads,[root+'/laoban.json']);
    }
    const resources=new Map([['config/base.json',JSON.stringify({parents:['../../outside.json']})]]);
    const f=inventoryFixture(resources);f.doc('laoban.json',{parents:['@laoban@/config/base.json']});
    await assert.rejects(load(f,resources),{message:'Unsafe bundled configuration reference: ../../outside.json'});
});

test('unsafe nested keys are rejected before merging rather than silently filtered',async()=>{
    for(const key of ['__proto__','constructor','prototype']){
        const f=inventoryFixture();
        f.doc('laoban.json',{parents:['bad.json']});
        f.put('bad.json','file','{"properties":{"array":[{"'+key+'":"bad"}]}}');
        await assert.rejects(load(f),{message:'bad.json: unsafe configuration key'});
    }
});

test('source reobservation compares original bytes, not merged semantic equality, and rejects new nonordinary paths',async()=>{
    const f=inventoryFixture();
    f.doc('laoban.json',{parents:['base.json']});f.doc('base.json',{properties:{one:1}});
    const result=await load(f);
    f.put('base.json','file','{ "properties": { "one": 1 } }');
    await assert.rejects(verifyLegacyProjectSources(f.files,paths,root,result.localSources),{message:'Legacy configuration changed: base.json'});
    f.put('base.json','symlink');
    await assert.rejects(verifyLegacyProjectSources(f.files,paths,root,result.localSources),{message:'Missing or nonordinary configuration input: base.json'});
});
