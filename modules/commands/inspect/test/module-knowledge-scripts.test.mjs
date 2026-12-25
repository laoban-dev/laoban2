import {createRequire as requireFormats} from 'node:module';
const testFormats=requireFormats(import.meta.url)('@laoban/config-discovery').standardFileFormats(requireFormats(import.meta.url)('@laoban/yaml-format').yamlFileFormat);
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, mkdir, writeFile, rm, realpath, access} from 'node:fs/promises';
import {join,dirname,resolve} from 'node:path';
import {require, memoryCommand, memoryCli, invokeMemoryAction, newMemoryOutput, loadWorkspace, ok, run, json, fixture} from '../test-support/module-knowledge-fixture.mjs';

test('effective script inspection is per module, uses resolved actions and never executes scripts',async t=>{
    const {root,deep,write}=await fixture(t);
    const document=json(await run(deep,'scripts','--json'));
    assert.deepEqual(document.modules.map(m=>m.name),['a','b']);
    assert.equal(document.modules[0].scripts.check.steps[0].action.command,'pnpm test');
    assert.equal(document.modules[1].scripts.check.steps[0].action.command,'stack test');
    assert.equal(document.modules[0].scripts.unsafe.steps[0].action.executor,'file');
    assert.equal(document.modules[1].scripts.unsafe,undefined);
    await assert.rejects(access(join(root,'a','should-not-exist')));
    await write('c/module.laoban.yaml',{name:'c'});
    assert.equal((await run(deep,'variables','--json')).status,0);
    const incomplete=await run(deep,'scripts','--json');assert.notEqual(incomplete.status,0);assert.equal(incomplete.stdout,'');
    assert.match(incomplete.stderr,/expected at least one step/);
    assert.equal(json(await run(deep,'scripts','-m','^a$','--json')).modules.length,1);
});

test('strict canonical validation precedes selector, warnings remain stderr, focused observations',async t=>{
    const {root,deep,write}=await fixture(t);
    const focused=await run(deep,'variables','--metrics','--profile','--debug','--focus','variables','-m','^a$');
    assert.equal(focused.status,0,focused.stderr);assert.match(focused.stdout,/\[variables\]/);
    assert.match(focused.stdout,/variables.construct: 1/);assert.doesNotMatch(focused.stdout,/\[files\]|variables.load/);
    const scripts=await run(deep,'scripts','--metrics','--focus','scripts');
    assert.equal(scripts.status,0,scripts.stderr);assert.match(scripts.stdout,/scripts.resolve: 1/);assert.doesNotMatch(scripts.stdout,/variables.construct/);
    const invalid=await run(deep,'variables','--module','[','--json');assert.notEqual(invalid.status,0);assert.equal(invalid.stdout,'');
    assert.match(invalid.stderr,/invalid regex/);
    await write('.laoban/laoban.yaml',{parents:['ts','ts.yaml','hs'],projects:['child'],scripts:{check:{description:'Check'}}});
    const repeated=await run(deep,'variables','--json');assert.equal(repeated.status,0,repeated.stderr);JSON.parse(repeated.stdout);
    assert.match(repeated.stderr,/Warning: .*repeated reference/);assert.match(repeated.stderr,/recursive project composition/);
    await write('.laoban/hs.yaml',{inheritedBy:false,properties:false});
    const broken=await run(deep,'variables','-m','^a$','--json');assert.notEqual(broken.status,0);assert.equal(broken.stdout,'');
    assert.match(broken.stderr,/properties/);
    await rm(join(root,'.laoban','laoban.yaml'));
    const missing=await run(deep,'variables','--json');assert.notEqual(missing.status,0);assert.equal(missing.stdout,'');
    assert.match(missing.stderr,/Missing configuration file/);
    assert.equal((await run(deep,'modules','--json')).status,0);
});

test('declarative variables and scripts command uses memory CLI and injected prepared workspace',async()=>{
    const directory=resolve('knowledge-cli-memory'), config=join(directory,'.laoban','laoban.yaml'), calls=[];
    const files={inspect:async p=>p===config?'file':[directory,join(directory,'.laoban')].includes(p)?'directory':undefined,
        paths:requireFormats(import.meta.url)('@laoban/filesystem-local').nativePathOperations,canonicalPath:async p=>p,pathIdentity:p=>p,readBytes:async()=>new TextEncoder().encode(JSON.stringify({scripts:{x:{description:'X',script:'echo x'}}}))};
    const modules={findModuleFiles:async()=>({value:['a/module.laoban.yaml']}),readModuleDocument:async()=>({value:{name:'a'}})};
    const workspace=ok(await loadWorkspace(files,modules,directory,testFormats)), root=memoryCommand('laoban'), output=newMemoryOutput(), error=newMemoryOutput();
    const {registerCommands}=require('../test-support/commands.cjs');
    registerCommands(memoryCli,root,{formats:testFormats,cwd:()=>directory,output:output.write,error:error.write,loadProject:async()=>{throw Error('not metadata')},
        configFiles:files,zip:async()=>{throw Error('not zip')},loadWorkspace:async dir=>{calls.push(dir);return {value:workspace}}});
    const admin=root.children.find(c=>c.name==='admin');
    const variables=admin.children.find(c=>c.name==='variables'),scripts=admin.children.find(c=>c.name==='scripts');
    assert.ok(variables.options.some(o=>o.flags==='--full'));assert.ok(!scripts.options.some(o=>o.flags==='--full'));assert.deepEqual(calls,[]);
    await invokeMemoryAction(variables,[],{json:true,full:true});
    await invokeMemoryAction(scripts,[],{json:true,directory:'explicit'});
    const documents=output.read().trim().split('\n').map(JSON.parse);
    assert.equal(documents[0].modules[0].variables.moduleName,'a');assert.equal(documents[1].modules[0].scripts.x.steps[0].action.command,'echo x');
    assert.deepEqual(calls,[directory,'explicit']);assert.equal(error.read(),'');
});
