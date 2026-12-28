import {test} from 'node:test';
import assert from 'node:assert/strict';
import {templateSourceReader,effectiveTemplateLoader} from '../src/migration-template-source';
import {inventoryFixture,paths,root} from '../test-support/migration-inventory-fixture';

const fixture=(resources:ReadonlyMap<string,string>=new Map())=>{
    const f=inventoryFixture(resources),source=templateSourceReader(f.files,paths,root,resources),warnings=new Set<string>();
    return {...f,source,warnings,...effectiveTemplateLoader(source,paths,f.formats,warnings)};
};

test('authored parent order, deletes and reintroductions preserve effective file ordering and cached reads',async()=>{
    const f=fixture();
    f.doc('base/.template.json',{files:{x:{},y:{},empty:{directory:{}}}});
    f.doc('a/.template.json',{parent:'../base',files:{x:{source:'a-x'},a:{}}});
    f.doc('b/.template.json',{parent:'../base',files:{x:{source:'b-x'},b:{}}});
    f.doc('child/.template.json',{parent:[{src:'../a',delete:['x','y']},'../b'],files:{child:{}}});
    const effective=await f.load('child/.template.json');
    assert.deepEqual([...effective.files.keys()],['a','x','y','b','child']);
    assert.equal(effective.files.get('x')?.layers[0]?.source,'b/b-x');
    assert.deepEqual([...effective.own],['child']);
    assert.equal(effective.deleted,true);
    assert.deepEqual([...f.warnings],['base/.template.json: empty directory empty needs manual review (V2 generates files only)']);
    assert.deepEqual(f.reads,['/repo/child/.template.json','/repo/a/.template.json','/repo/base/.template.json','/repo/b/.template.json']);
    assert.equal(await f.load('child/.template.json'),effective);
    assert.equal(f.reads.length,4);
});

test('parent acquisition failures precede bad delete syntax; cycles can be retried after a failure',async()=>{
    const f=fixture();
    f.doc('child/.template.json',{parent:{src:'../missing',delete:42},files:[]});
    await assert.rejects(f.load('child/.template.json'),/Missing or nonordinary source: missing/);
    f.doc('missing/.template.json',{parent:'../child',files:[]});
    await assert.rejects(f.load('child/.template.json'),/Template inheritance cycle: child/);
    // A new conversion invocation obtains a fresh source observation.
    const g=fixture();
    g.doc('child/.template.json',{parent:{src:'../base',delete:42},files:[]});
    g.doc('base/.template.json',{files:[]});
    await assert.rejects(g.load('child/.template.json'),/Invalid parent delete declaration/);
    assert.deepEqual(g.reads,['/repo/child/.template.json','/repo/base/.template.json']);
});

test('native and bundled source identities are isolated and source bytes reobserved before writing',async()=>{
    const resources=new Map([['templates/a/source','bundle']]),f=fixture(resources);
    const bundled=f.source.resolve('@laoban@/templates/a','source');
    assert.equal(bundled,'@laoban@/templates/a/source');
    f.put('templates/a/source','file','local');
    const local=f.source.resolve('templates/a','source');
    const decode=(b:Uint8Array)=>new TextDecoder().decode(b);
    assert.equal(decode(await f.source.read(bundled)),'bundle');
    assert.equal(decode(await f.source.read(local)),'local');
    await f.source.read(local);
    assert.deepEqual(f.reads,['/repo/templates/a/source']);
    await f.source.verifyUnchanged();
    assert.deepEqual(f.reads,['/repo/templates/a/source','/repo/templates/a/source']);
    f.put(local,'file','changed');
    await assert.rejects(f.source.verifyUnchanged(),/Legacy template source changed: templates\/a\/source/);
    f.put(local,'file','local');
    resources.set('templates/a/source','changed');
    await assert.rejects(f.source.verifyUnchanged(),/Legacy template source changed: @laoban@/);
    await assert.rejects(f.source.read('@laoban@/templates/a/missing'),/Missing bundled source/);
    assert.throws(()=>f.source.resolve('@laoban@/templates/a','../../../escape'),/Unsafe bundled reference/);
    assert.throws(()=>f.source.resolve('templates/a','https://example.com/file'),/External reference/);
    assert.throws(()=>f.source.resolve('templates/a','../../../escape'));
    f.put('alias','symlink');
    await assert.rejects(f.source.read('alias/file'),/Missing or nonordinary source/);
});
