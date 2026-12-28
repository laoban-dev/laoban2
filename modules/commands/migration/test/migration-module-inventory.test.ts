import {test} from 'node:test';
import assert from 'node:assert/strict';
import type {MigrationDiagnostic} from '../src/migration-evidence';
import type {AcquiredFile} from '../src/migration-source-access';
import {discoverMigrationModules,moduleEvidence} from '../src/migration-module-inventory';
import {inventoryFixture,root} from '../test-support/migration-inventory-fixture';

const registry={registrations:new Map([['known',{base:root,reference:'templates/known'}]]),parentsUnresolved:false};
const old=(name:string,template='known')=>({name,template});
const current=(name:string)=>({name,language:'typescript'});

test('module scan preserves traversal order, skips explicit template roots, nested markers, linked and generated trees',async()=>{
    const f=inventoryFixture();
    for(const dir of ['z','ignored/a','a','templates/catalogue','legacy/templates','nested-git','nested-v2','nested-v1','NODE_MODULES','dist','dist-newstyle','.stack-work','.idea'])
        f.doc(dir+'/package.details.json',old(dir));
    f.put('nested-git/.git','file');f.put('nested-v2/.laoban','file');f.put('nested-v1/laoban.json','file');
    f.put('linked','symlink');f.put('package.details.json','directory');
    f.doc('package.details.json/module.laoban.yaml',current('do-not-scan'));
    f.doc('a/module.laoban.yaml',current('a'));
    f.put('ignored/.gitignore','file');
    f.put('broken','directory');f.failedLists.add(root+'/broken');
    const excluded=new Set([root+'/templates/catalogue',root+'/legacy/templates']);
    const found=await discoverMigrationModules(f.source,root,excluded,registry,false);
    assert.deepEqual(found.modules.map(m=>[m.directory,m.state]),[['.','invalid'],['a','both'],['ignored/a','legacy-only'],['z','legacy-only']]);
    assert.deepEqual(found.diagnostics.map(d=>[d.code,d.path]),[['not-ordinary-file','package.details.json'],['scan-failed','broken']]);
    assert.deepEqual(f.listed,[root,root+'/a',root+'/broken',root+'/ignored',root+'/ignored/a',root+'/legacy',root+'/nested-git',root+'/nested-v1',root+'/nested-v2',root+'/templates',root+'/z']);
    assert.deepEqual(found.packageDescriptors,[]);
});

test('invalid readable identities still conflict and participate in duplicate detection on each side independently',async()=>{
    const f=inventoryFixture();
    f.doc('b/package.details.json',{name:'dup',template:'unknown',guards:false});
    f.doc('b/module.laoban.yaml',current('new'));
    f.doc('a/package.details.json',old('dup'));
    f.doc('a/module.laoban.yaml',current('new'));
    f.doc('c/package.details.json',old('c','unknown'));
    const found=await discoverMigrationModules(f.source,root,new Set(),registry,true);
    assert.deepEqual(found.modules.map(m=>[m.directory,m.state]),[['a','conflict'],['b','invalid'],['c','legacy-only']]);
    assert.deepEqual(found.diagnostics.map(d=>[d.code,d.path]),[
        ['module-identity-conflict','a/module.laoban.yaml'],['invalid-legacy-module','b/package.details.json'],
        ['module-identity-conflict','b/module.laoban.yaml'],['unknown-legacy-template','b/package.details.json'],
        ['unknown-legacy-template','c/package.details.json'],['duplicate-legacy-module','.'],['duplicate-current-module','.']
    ]);
    assert.deepEqual(found.packageDescriptors.map(d=>[d.directory,d.path,d.document.name]),[
        ['a','a/module.laoban.yaml','new'],['b','b/module.laoban.yaml','new'],['c','c/package.details.json','c']
    ]);
});

test('module interpretation is independent of acquisition and retains diagnostic order and descriptor precedence',()=>{
    const diagnostic:MigrationDiagnostic={severity:'error',code:'invalid-document',path:'a/package.details.json',message:'invalid'};
    const legacy:AcquiredFile={file:{path:'a/package.details.json',state:'invalid',name:'old',template:'maybe'},document:old('old','maybe'),diagnostics:[diagnostic]};
    const fresh:AcquiredFile={file:{path:'a/module.laoban.yaml',state:'invalid',name:'new'},document:{name:'new',language:false},diagnostics:[]};
    const unresolved={...registry,parentsUnresolved:true};
    const found=moduleEvidence('a',legacy,fresh,unresolved,true);
    assert.equal(found.module.state,'invalid');
    assert.deepEqual(found.diagnostics.map(d=>[d.severity,d.code]),[['error','invalid-document'],['error','module-identity-conflict'],['warning','unresolved-module-template']]);
    assert.equal(found.packageDescriptor?.document,fresh.document);
    const unreadable:AcquiredFile={file:{path:fresh.file.path,state:'invalid'},diagnostics:[]};
    assert.equal(moduleEvidence('a',legacy,unreadable,registry,true).packageDescriptor?.document,legacy.document);
    assert.equal(moduleEvidence('a',legacy,fresh,registry,false).packageDescriptor,undefined);
});
