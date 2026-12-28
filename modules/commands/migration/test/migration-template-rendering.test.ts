import {test} from 'node:test';
import assert from 'node:assert/strict';
import {errors,value} from '@laoban/errors';
import {configuredNoEmit,hasManifestBuild,templateLayerFilename,templateLayerSpec,planTemplateOutput} from '../src/migration-template-rendering';
import {effectiveTemplateLoader,templateSourceReader} from '../src/migration-template-source';
import type {LegacyFile} from '../src/migration-template-conversion-rules';
import {inventoryFixture,paths,root} from '../test-support/migration-inventory-fixture';

test('only explicit boolean noEmit changes the previous setting; any own build suppresses default',()=>{
    assert.equal(configuredNoEmit(errors('invalid'),true),true);
    assert.equal(configuredNoEmit(value({compilerOptions:{noEmit:'false'}}),true),true);
    assert.equal(configuredNoEmit(value({compilerOptions:{noEmit:false}}),true),false);
    assert.equal(configuredNoEmit(value({compilerOptions:{noEmit:true}}),false),true);
    assert.equal(hasManifestBuild([{}, {scripts:{build:null}}]),true);
    assert.equal(hasManifestBuild([{scripts:{test:'test'}},null]),false);
});

test('layer numbering excludes standalone targets but reserves descriptor and layers names case insensitively',()=>{
    const layer={source:'a',templated:true,parse:'json'};
    const file:LegacyFile={target:'package.json',layers:[layer,layer],sample:true,packageJson:true};
    assert.deepEqual(templateLayerFilename({...file,layers:[layer]},3),{filename:'package.json',index:3});
    assert.deepEqual(templateLayerFilename({...file,target:'Template.YAML',layers:[layer]},3),{filename:'layers/004/Template.YAML',index:4});
    assert.deepEqual(templateLayerFilename({...file,target:'Layers/x',layers:[layer]},4),{filename:'layers/005/Layers/x',index:5});
    assert.deepEqual(templateLayerSpec(file,layer,'layers/006/package.json',false),{
        file:'layers/006/package.json',target:'package.json',template:'dollarsBrace',parse:'json',ownership:'create-if-missing'
    });
    assert.deepEqual(templateLayerSpec(file,layer,'layers/007/package.json',true),{
        file:'layers/007/package.json',target:'package.json',template:'dollarsBrace',parse:'json',ownership:'create-if-missing',
        inject:[{from:"moduleDetails.packageJson|defaultFrom('languageContributions')",to:''}]
    });
});

test('rendered output uses effective configs, existing builds, exact old repair bytes, and ordered layers',async()=>{
    const f=inventoryFixture();
    f.doc('t/.template.json',{files:{
        'tsconfig.json':{source:['true.json','invalid.json','false.json'],mergeWithParent:'json'},
        'package.json':{source:['base.json','own.json'],postProcess:'packageJson()',template:'${}'},
        'README.md':{source:'readme'}
    }});
    f.doc('t/true.json',{compilerOptions:{noEmit:true}});
    f.put('t/invalid.json','file','not JSON');
    f.doc('t/false.json',{compilerOptions:{noEmit:false}});
    f.doc('t/base.json',{scripts:{build:'custom-build'}});
    f.doc('t/own.json',{name:'${packageDetails.name}'});
    f.put('t/readme','file','unchanged');
    const source=templateSourceReader(f.files,paths,root,new Map());
    const {load}=effectiveTemplateLoader(source,paths,f.formats,new Set());
    const legacy=await load('t/.template.json'),opts={name:'react',folder:'output',legacy,parent:undefined,selected:[...legacy.files.values()]};
    const ctx={paths,formats:f.formats,read:source.read,compilerPackage:{devDependencies:{compiler:'npm:typescript@5.8.3'}}};
    const planned=await planTemplateOutput(ctx,opts);
    const decode=(b:Uint8Array)=>new TextDecoder().decode(b);
    assert.deepEqual(planned.planned.map(p=>p.target),[
        'output/layers/001/tsconfig.json','output/layers/002/tsconfig.json','output/layers/003/tsconfig.json',
        'output/layers/004/package.json','output/layers/005/package.json','output/README.md'
    ]);
    assert.equal(planned.document.language,'typescript');
    assert.equal(planned.planned.every(p=>p.previous===undefined),true);
    assert.equal(decode(planned.planned[4]!.bytes),'{"name":${moduleDetails.name|json}}');
    f.doc('t/base.json',{});
    const fresh=templateSourceReader(f.files,paths,root,new Map());
    const second=await planTemplateOutput({...ctx,read:fresh.read},opts);
    const last=second.planned[4]!;
    assert.equal(decode(last.previous!),decode(planned.planned[4]!.bytes));
    assert.match(decode(last.bytes),/node .*projectOffset.*compiler\/bin\/tsc/);
    assert.match(decode(last.bytes),/--noEmit false --outDir dist --noEmitOnError/);
});
