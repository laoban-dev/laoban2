import {createRequire as requireFormats} from 'node:module';
const testFormats=requireFormats(import.meta.url)('@laoban/config-discovery').standardFileFormats(requireFormats(import.meta.url)('@laoban/yaml-format').yamlFileFormat);
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {memoryCli, memoryCommand, invokeMemoryAction, newMemoryOutput, registerCommands, parseModule, valueOrThrow, run, json, fixture} from '../test-support/module-listing-fixture.mjs';

test('module discovery observations are independently selectable, and load failures still counted',async t=>{
    const {deep}=await fixture(t);
    const modules=await run(deep,'--focus','modules','admin','modules','--metrics','--profile','--debug');
    assert.equal(modules.status,0,modules.stderr);assert.match(modules.stdout,/modules.select: 1/);assert.match(modules.stdout,/\[modules\]/);assert.doesNotMatch(modules.stdout,/\[files\]|modules.load/);
    const failed=await run(deep,'admin','modules','--directory','missing','--metrics','--focus','files');
    assert.notEqual(failed.status,0);assert.match(failed.stdout,/modules.load: 1/);assert.match(failed.stdout,/modules.load.failure: 1/);assert.doesNotMatch(failed.stdout,/Workspace:/);
});

test('same declaration and actual handler tested using the memory CLI and injected project source',async()=>{
    const root=memoryCommand('laoban'),output=newMemoryOutput(),error=newMemoryOutput(),calls=[];
    const project={definition:{identity:{name:'demo',description:null,directory:'root'},references:[]},componentDefinitions:new Map(),
        modules:[valueOrThrow(parseModule('a/module.laoban.yaml',{name:'a',component:'example'}))]};
    registerCommands(memoryCli,root,{formats:testFormats,cwd:()=>'/cwd',output:output.write,error:error.write,loadWorkspace:async()=>{throw Error('not knowledge')},configFiles:{},zip:async()=>{throw Error('not zip')},
        loadProject:async directory=>{calls.push(directory);return {value:project,warnings:['sample warning']}}});
    const admin=root.children.find(c=>c.name==='admin'),modules=admin.children.find(c=>c.name==='modules');
    assert.equal(modules.rejectExcess,true);assert.ok(modules.options.some(o=>o.flags==='-m, --module <pattern>'));
    assert.deepEqual(calls,[]);await invokeMemoryAction(modules,[],{json:true,directory:'explicit',module:'^a$'});
    assert.deepEqual(calls,['explicit']);assert.equal(JSON.parse(output.read()).project.components[0].moduleCount,1);
    assert.equal(error.read(),'Warning: sample warning\n');
});
