import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, mkdir, writeFile, rm, realpath, access} from 'node:fs/promises';
import {join,dirname,resolve} from 'node:path';
import {run, json, fixture} from '../test-support/module-knowledge-fixture.mjs';

test('admin templates reports canonical and inherited definitions without writing source or target files',async t=>{
    const {root,deep,write}=await fixture(t);
    await write('.laoban/laoban.yaml',{name:'example-project',templates:{child:'templates/child.yaml',base:'templates/base.yaml'}});
    await write('.laoban/templates/base.yaml',{language:'typescript',files:['a.txt']});
    await write('.laoban/templates/child.yaml',{parent:'base',files:['b.txt']});
    await write('a/module.laoban.yaml',{name:'a',template:'child'});
    const view=json(await run(deep,'templates','--json'));
    assert.deepEqual(view.projects[0].templates.map(t=>t.name),['base','child']);
    assert.deepEqual(view.projects[0].templates[1].effective.lineage,['base','child']);
    assert.equal(view.projects[0].templates[1].effective.language,'typescript');
    assert.deepEqual(view.projects[0].templates[1].effective.files.map(f=>f.target),['a.txt','b.txt']);
    await assert.rejects(access(join(root,'a','a.txt')));
    await write('.laoban/templates/base.yaml',{parent:'child'});
    const failed=await run(deep,'templates','--json');assert.notEqual(failed.status,0);assert.equal(failed.stdout,'');
    assert.match(failed.stderr,/cycle/i);
});
