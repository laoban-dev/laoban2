import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
const testFormats=require('@laoban/config-discovery').standardFileFormats(require('@laoban/yaml-format').yamlFileFormat);
import {test} from 'node:test';
import assert from 'node:assert/strict';
const {memoryCli,memoryCommand,invokeMemoryAction}=require('@laoban/cli-transport');

const {registerCommands}=require('../src/commands');


const {increment,newMemoryOutput}=require('@laoban/observability');


test('actual application command description and handler tested without Commander or filesystem',async()=>{
    const root=memoryCommand('laoban',{metrics:true,focus:'zip'}), calls=[], output=newMemoryOutput();
    registerCommands(memoryCli,root,{formats:testFormats,cwd:()=>'/cwd',output:output.write,error:()=>{},loadWorkspace:async()=>{throw Error('not knowledge')},configFiles:{},loadProject:async()=>{throw Error('must not load')},zip:async(ctx,directory)=>{
        calls.push(directory);assert.equal(ctx.metrics('files').enabled,false);increment(ctx.metrics('zip'),'demo');
    }});
    assert.deepEqual(root.children.filter(c=>!c.hidden).map(c=>c.name),['task','patch','release','admin','version','serve','run']);
    const admin=root.children.find(c=>c.name==='admin');
    for(const name of ['zip','init','clean','debt','config','update','log']){
        assert.equal(root.children.find(c=>c.name===name).hidden,true);
        assert.equal(admin.children.find(c=>c.name===name).hidden,undefined);
    }
    assert.equal(root.children.find(c=>c.name==='script').hidden,true);
    assert.deepEqual(root.options.map(o=>o.flags),['--metrics','--profile','--debug','--focus <systems>','--clip']);
    const zip=admin.children.find(c=>c.name==='zip');assert.equal(zip.rejectExcess,true);assert.equal(zip.options[0].flags,'--directory <path>');
    assert.deepEqual(calls,[]);
    await invokeMemoryAction(zip,[],{directory:'/explicit'});await invokeMemoryAction(zip);
    assert.deepEqual(calls,['/explicit','/cwd']);
    assert.equal(output.read(),'Metrics:\n  demo: 1\nMetrics:\n  demo: 1\n');
});
