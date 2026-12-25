import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm,realpath} from 'node:fs/promises';
import {join,dirname} from 'node:path';
import {runCliProcess} from '../test-support/cli-fixture.mjs';
import {run, json, fixture} from '../test-support/module-listing-fixture.mjs';

test('Haskell listing contract: nearest root, ordered table and exact JSON shape, components omit member rows',async t=>{
    const {root,project,deep}=await fixture(t);
    const result=await run(deep,'admin','modules');assert.equal(result.status,0,result.stderr);
    for(const word of ['Workspace:','Root example','Hello module','typescript','example','modules/hello','Root component'])assert.ok(result.stdout.includes(word),word);
    assert.doesNotMatch(result.stdout,/nested-module|unused/);
    const rows=result.stdout.trimEnd().split('\n').slice(2);
    assert.deepEqual(rows.map(row=>row.trim().split(/\s+/)[0]),['main-project','example','hello']);
    assert.match(rows[2],/^    hello/);
    const decoded=json(await run(deep,'admin','modules','--json'));
    assert.deepEqual(decoded,{root:(await realpath(project)).replace(/\\/g,'/'),project:{name:'main-project',description:'Root example',directory:'.',shared:false,
        components:[{name:'example',description:'Root component',languages:['typescript'],moduleCount:1,modules:[
            {name:'hello',language:'typescript',component:'example',description:'Hello module',directory:'modules/hello',file:'modules/hello/module.laoban.yaml'}
        ]}],projects:[]}});
    assert.deepEqual(json(runCliProcess(root,['admin','modules','--directory','project with spaces','--json'])),decoded);
    const components=await run(deep,'admin','components');assert.equal(components.status,0);assert.match(components.stdout,/MODULES/);assert.doesNotMatch(components.stdout,/Hello module/);
    const componentJson=json(await run(deep,'admin','components','--component','^example$','--module','^hello$','--json'));
    assert.deepEqual(componentJson.project.components,[{name:'example',description:'Root component',languages:['typescript'],moduleCount:1}]);
    const child=json(await run(root,'admin','modules','--directory',join(project,'demos','nested'),'--json'));
    assert.equal(child.project.name,'nested');assert.equal(child.project.components[0].modules[0].directory,'.');
});

test('module selectors, component language summaries and empty selections',async t=>{
    const {deep,write}=await fixture(t);
    await write('modules/java-module/module.laoban.yaml','name: java-module\ncomponent: example\nlanguage: java');
    await write('modules/second-ts/module.laoban.yaml','name: second-ts\ncomponent: example\nlanguage: typescript');
    await write('modules/unassigned/module.laoban.yaml','name: unassigned');
    const mixed=json(await run(deep,'admin','components','-c','^example$','--json'));
    assert.deepEqual(mixed.project.components,[{name:'example',description:'Root component',languages:['java','typescript'],moduleCount:3}]);
    const selected=json(await run(deep,'admin','modules','-c','^example$','-m','^hello$','--project','^main-project$','--folder','^modules/hello$','--json'));
    assert.deepEqual(selected.project.components[0].languages,['typescript']);assert.equal(selected.project.components[0].moduleCount,1);
    for(const args of [['-m','^HELLO$'],['-m','^hello$','-c','other'],['--project','^other$'],['--folder','^hello$']]){
        const empty=json(await run(deep,'admin','modules','--json',...args));assert.equal(empty.project.name,'main-project');assert.deepEqual(empty.project.components,[]);
    }
    const all=json(await run(deep,'admin','modules','--json'));
    assert.equal(all.project.components.at(-1).name,null);assert.equal(all.project.components.at(-1).modules[0].language,null);
});
