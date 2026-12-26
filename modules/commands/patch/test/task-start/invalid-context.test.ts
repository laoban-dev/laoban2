import {test} from 'node:test';
import assert from 'node:assert/strict';
import {deliveryFixture,runCli} from '../../test-support/typed-fixture';
import {archives,run,put,threadList} from '../../test-support/task-start-support';

test('invalid config, missing file, unsafe path, unknown variable and inheritance cycle create no thread or archive',async t=>{
    const f=await deliveryFixture(runCli,t);
    const scenarios=[
        [{prompt:'hi',context:[{type:'file',path:'../outside.txt'}]},/project-relative path/],
        [{prompt:'hi',context:[{type:'file',path:'missing.txt'}]},/not found/],
        [{prompt:'hi',context:[{type:'google-doc',title:'Misleading',url:'https://example.com/not-a-doc'}]},/Google Docs URL/],
        [{prompt:'${unknown}'},/Unknown init.yaml prompt variable/],
        [{context:[]},/prompt is required/],
        [{prompt:'hi',parents:['init']},/cycle/i],
        [{prompt:'hi',context:[{type:'text',text:'ok',typo:true}]},/expected file/]
    ] as const;
    for(const [doc,expected] of scenarios){
        await put(f,doc);
        const r=await run(f,'Task');assert.notEqual(r.status,0,r.stdout);assert.match(r.stderr,expected);
        assert.deepEqual(await threadList(f),[]);assert.deepEqual(await archives(f),[]);
    }
});
