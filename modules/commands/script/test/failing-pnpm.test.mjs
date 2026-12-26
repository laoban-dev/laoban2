import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readdir,rm,cp,stat,readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {ok, fixture} from '../test-support/failing-fixture.mjs';

test('native pnpm retry runs one filtered test command, collects only its module reports and clears via ordinary status',async t=>{
    const {root,config,store,add,plan,success}=await fixture(t);
    await writeFile(join(root,'package.json'),JSON.stringify({name:'fixture',private:true}));
    await writeFile(join(root,'pnpm-workspace.yaml'),'packages:\n  - modules/*\n');
    for(const name of ['a','b','c','d','e','f']){
        const directory=join(root,'modules',name);
        await writeFile(join(directory,'package.json'),JSON.stringify({name,private:true,scripts:{test:'node producer.cjs'}}));
        await writeFile(join(directory,'producer.cjs'),`const fs=require('node:fs');fs.writeFileSync('ran','yes');fs.writeFileSync('test-results.json',JSON.stringify({success:true,duration_ms:10,counts:{tests:3,passed:3,failed:0,skipped:0,todo:0,cancelled:0,suites:1}}));`);
    }
    await add('b','test',false);await add('c','compile',false);await add('a','test',true);
    const p=await plan('test');
    assert.equal(p.nodes.length,2);assert.equal(p.nodes[0].action.command,'pnpm install');assert.deepEqual(p.nodes[1].action.validationMembers,['b']);
    await success('test','--failing');
    assert.ok((await stat(join(root,'modules','b','ran'))).isFile());
    for(const name of ['a','c','d','e','f'])await assert.rejects(stat(join(root,'modules',name,'ran')),{code:'ENOENT'});
    assert.ok((await stat(join(config,'results','modules','b','test-results.json'))).isFile());
    const statuses=ok(await store.readStatus());
    const recovery=statuses.find(r=>r.attribution.module==='b'&&r.succeeded);
    assert.deepEqual(recovery.metrics,{tests:3,passed:3,failed:0,skipped:0,todo:0,cancelled:0,suites:1});
    assert.deepEqual((await plan('test')).nodes,[]);
    assert.deepEqual((await plan('check')).impact.affected,['c']);
});
