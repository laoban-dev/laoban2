import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
import {test} from 'node:test';
import assert from 'node:assert/strict';
const {archiveProjectFiles, archiveProjectFilesWith, createProjectZip, observedArchiveWriter, unobservedArchiveStages}=require('../src/index');

const bytes = new Uint8Array([1,2,3]);
const modifiedAt = new Date('2026-01-01T00:00:00Z');
const paths = ['source.hs','fixture.zip','a/.env','a/.log','a.exe','a/.stack-work/build/A.hi','node_modules/example/index.js'];
const entries = paths.map(path => ({path,bytes,modifiedAt}));
const source = {listFiles:async root=>{assert.equal(root,'project');return paths;},readFileContent:async(root,path)=>{assert.equal(root,'project');assert.ok(paths.includes(path));return {bytes,modifiedAt};}};
const writer = async (destination,actual)=>{assert.deepEqual(actual,entries);return destination+'/archive.zip';};
test('archive source owns selection and order; root discovery and separate destinations',async()=>{
    assert.equal(await createProjectZip(async d=>{assert.equal(d,'project/module');return 'project';},source,writer,'project/module'),'project/archive.zip');
    assert.equal(await archiveProjectFiles(source,writer,'project','other-destination'),'other-destination/archive.zip');
});
test('observer receives members only after successful publication',async()=>{
    assert.equal(await archiveProjectFiles(source,observedArchiveWriter(writer,actual=>assert.deepEqual(actual,entries)),'project','project'),'project/archive.zip');
    await assert.rejects(archiveProjectFiles(source,observedArchiveWriter(async()=>{throw Error('write failed')},()=>assert.fail('observer called')),'project','project'),/write failed/);
});
test('stage decorators receive results in sequence and failures stop later phases',async()=>{
    const events=[];
    const stages={listFiles:async op=>{const r=await op();assert.deepEqual(r,paths);events.push('list');return r;},readFiles:async op=>{const r=await op();assert.deepEqual(r,entries);events.push('all');return r;},readFile:async op=>{const r=await op();assert.ok(paths.includes(r.path));events.push(r.path);return r;},writeArchive:async op=>{const r=await op();events.push('write');return r;}};
    assert.equal(await archiveProjectFilesWith(stages,source,writer,'project','project'),'project/archive.zip');
    assert.deepEqual(events,['list',...paths,'all','write']);
    await assert.rejects(archiveProjectFilesWith({...unobservedArchiveStages,listFiles:async()=>{throw Error('listing failed')}}, {listFiles:async()=>assert.fail(),readFileContent:async()=>assert.fail()},async()=>assert.fail(),'project','project'),/listing failed/);
});
test('read, missing selected file, and discovery failures prevent archive creation',async()=>{
    for(const message of ['read failed','missing file']){
        await assert.rejects(archiveProjectFiles({...source,readFileContent:async()=>{throw Error(message)}},async()=>assert.fail(),'project','project'),new RegExp(message));
    }
    await assert.rejects(createProjectZip(async()=>{throw Error('discovery failed')},source,async()=>assert.fail(),'missing'),/discovery failed/);
});
