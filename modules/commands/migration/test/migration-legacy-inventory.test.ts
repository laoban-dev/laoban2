import {test} from 'node:test';
import assert from 'node:assert/strict';
import type {MigrationFile} from '../src/migration-evidence';
import {inventoryFixture,root} from '../test-support/migration-inventory-fixture';
import {discoverLegacyProject} from '../src/migration-legacy-project-inventory';
import {discoverLegacyTemplates} from '../src/migration-legacy-template-inventory';
import {validateLegacyConfig} from '../src/migration-document-validation';

const rootFile='/repo/laoban.json';
const setup=(resources:ReadonlyMap<string,string>=new Map())=>{
    const {source,put,doc,reads,inspected}=inventoryFixture(resources);
    const project=async()=>discoverLegacyProject(source,rootFile,await source.document(rootFile,d=>validateLegacyConfig('laoban.json',d)));
    const catalogue=(registrations:Record<string,string>,state:MigrationFile['state']='valid')=>
        discoverLegacyTemplates(source,root,{path:'laoban.json',state},new Map(Object.entries(registrations).map(([name,reference])=>[name,{base:root,reference}])));
    return {source,put,doc,reads,inspected,project,catalogue};
};
test('configuration diamond preserves depth-first edge order, reads repeated edges but registers shared declarations once',async()=>{
    const f=setup();
    f.doc('laoban.json',{parents:['parents/a.json','parents/b.json'],templates:{win:'root'},scripts:{z:{},a:{}}});
    f.doc('parents/a.json',{parents:['shared.json'],templates:{win:'a',other:'a'}});
    f.doc('parents/b.json',{parents:['shared.json'],templates:{other:'b'}});
    f.doc('parents/shared.json',{templates:{win:'shared',only:'shared'},scripts:{common:{}}});
    const project=await f.project();
    assert.deepEqual(project.parents,[
        {from:'parents/a.json',reference:'shared.json',state:'local'}, {from:'laoban.json',reference:'parents/a.json',state:'local'},
        {from:'parents/b.json',reference:'shared.json',state:'local'}, {from:'laoban.json',reference:'parents/b.json',state:'local'}
    ]);
    assert.deepEqual([...project.registrations],[['win',{base:root,reference:'root'}],['only',{base:'/repo/parents',reference:'shared'}],['other',{base:'/repo/parents',reference:'b'}]]);
    assert.deepEqual(project.scripts,[{name:'common',from:'parents/shared.json'},{name:'a',from:'laoban.json'},{name:'z',from:'laoban.json'}]);
    assert.equal(f.reads.filter(p=>p.endsWith('shared.json')).length,2);
    assert.deepEqual(project.diagnostics,[]);assert.equal(project.parentsUnresolved,false);
});
test('configuration cycles, invalid readable parents, missing and external references keep their exact states and findings',async()=>{
    const f=setup(new Map([['bundled.json','{"templates":{"offline":"templates/t"}}']]));
    f.doc('laoban.json',{parents:['bad.json','missing.json','https://example.org/config','@laoban@/bundled.json']});
    f.doc('bad.json',{parents:['laoban.json'],scripts:{kept:{}},properties:null,templates:{good:'t',bad:42}});
    const project=await f.project();
    assert.deepEqual(project.parents.map(p=>[p.reference,p.state]),[
        ['laoban.json','invalid'],['bad.json','invalid'],['missing.json','missing'],['https://example.org/config','unresolved'],['@laoban@/bundled.json','bundled']
    ]);
    assert.deepEqual(project.diagnostics.map(d=>d.code),['invalid-legacy-config','legacy-parent-cycle','invalid-template-reference','missing-legacy-parent','unresolved-legacy-parent']);
    assert.deepEqual(project.scripts,[{name:'kept',from:'bad.json'}]);
    assert.equal(project.registrations.get('good')?.reference,'t');
    assert.equal(project.registrations.get('offline')?.base,'@laoban@/');
    assert.equal(project.parentsUnresolved,true);
});
test('orphan registration is conditional, does not overwrite registered names, and is reported in listing order',async()=>{
    const f=setup();
    f.doc('templates/z/.template.json',{files:[]});f.doc('templates/a/.template.json',{files:[]});
    f.doc('templates/known/.template.json',{files:[]});f.doc('elsewhere/.template.json',{files:[]});
    const healthy=await f.catalogue({known:'elsewhere'});
    assert.deepEqual(healthy.templates.map(t=>t.name),['known']);
    const invalid=await f.catalogue({known:'elsewhere'},'invalid');
    assert.deepEqual(invalid.templates.map(t=>[t.name,t.path]),[['a','templates/a/.template.json'],['known','elsewhere/.template.json'],['z','templates/z/.template.json']]);
    assert.deepEqual(invalid.diagnostics.map(d=>[d.code,d.path]),[['unregistered-legacy-template','templates/z'],['unregistered-legacy-template','templates/a']]);
    assert.deepEqual([...invalid.excluded],['/repo/templates/a','/repo/elsewhere','/repo/templates/z']);
});
test('template traversal processes malformed parents and all entries without discarding valid evidence or reading resources',async()=>{
    const f=setup();
    f.doc('templates/t/.template.json',{parent:[{src:'../base',delete:42},null,'../missing'],defaultSrcPrefix:null,files:{
        dir:{directory:{nested:true}},first:{target:null,templated:'bad',postProcess:'packageJson(missing-input)',source:['ok',null,'../escape','absent']},
        last:{postProcess:'checkEnv(secret)'}
    }});
    f.doc('templates/base/.template.json',{files:[]});f.put('templates/t/ok','file');f.put('templates/t/last','file');f.put('templates/escape','file');
    const result=await f.catalogue({t:'templates/t'});
    assert.deepEqual(result.templates,[{name:'t',path:'templates/t/.template.json',state:'invalid',sources:['ok','../escape','absent','last']}]);
    assert.deepEqual(result.references.map(r=>[r.kind,r.reference,r.state]),[
        ['parent','../base','local'],['parent','../missing','missing'],['post-processor','missing-input','missing'],
        ['source','ok','local'],['source','../escape','unresolved'],['source','absent','missing'],['source','last','local']
    ]);
    assert.deepEqual(result.diagnostics.map(d=>d.code),[
        'invalid-legacy-template','invalid-legacy-template','unresolved-legacy-template-parent','invalid-legacy-template',
        'unsupported-template-directory','invalid-legacy-template','unsupported-templating','unresolved-post-processor-input',
        'invalid-legacy-template','unresolved-template-source','missing-template-source'
    ]);
    assert.deepEqual(f.reads,['/repo/templates/t/.template.json','/repo/templates/base/.template.json']);
    assert.ok(!f.inspected.includes('/repo/templates/escape'));
});
test('bundle aliases and repeated registrations reuse template evidence, cycle failures do not prevent unrelated templates',async()=>{
    const f=setup(new Map([
        ['a/.template.json','{"parent":"../b","files":{}}'],['b/.template.json','{"parent":"../a","files":{}}'],
        ['ok/.template.json','{"files":{"out":{"file":"@laoban@/shared/file"}}}'],['shared/file','private bytes']
    ]));
    const result=await f.catalogue({a:'@laoban@/a',alias:'@laoban@/a',ok:'@laoban@/ok'});
    assert.deepEqual(result.templates.map(t=>[t.name,t.state]),[['a','invalid'],['alias','invalid'],['ok','valid']]);
    assert.deepEqual(result.diagnostics.map(d=>d.code),['legacy-template-parent-cycle']);
    assert.deepEqual(result.references.map(r=>[r.reference,r.state]),[['../b','bundled'],['../a','bundled'],['@laoban@/shared/file','bundled']]);
    assert.deepEqual([...result.excluded],[]);assert.deepEqual(f.reads,[]);assert.deepEqual(f.inspected,[]);
});
test('unsafe source alone invalidates template despite warning-only diagnostics, unlike unresolved postprocessor input',async()=>{
    const f=setup();
    f.doc('templates/a/.template.json',{files:{out:{file:'../external'}}});
    f.doc('templates/b/.template.json',{files:{out:{postProcess:'packageJson(missing)'}}});
    f.put('templates/b/out','file');
    const result=await f.catalogue({a:'templates/a',b:'templates/b'});
    assert.deepEqual(result.templates.map(t=>t.state),['invalid','valid']);
    assert.deepEqual(result.diagnostics.map(d=>[d.severity,d.code]),[['warning','unresolved-template-source'],['warning','unresolved-post-processor-input']]);
});
