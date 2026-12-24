import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm,realpath} from 'node:fs/promises';
import {join,dirname} from 'node:path';
import {run, json, fixture} from '../test-support/module-listing-fixture.mjs';

test('invalid selectors/directories/declarations and duplicates cannot emit partial JSON or be hidden by selection',async t=>{
    const {deep,write,project}=await fixture(t);
    for(const args of [['--module','['],['--component','['],['--project','['],['--folder','['],['--directory','missing'],['--directory',''],['--directory',join(project,'.laoban','laoban.yaml')],['--module']]){
        const result=await run(deep,'admin','modules','--json',...args);assert.notEqual(result.status,0,args.join(' '));assert.ok(result.stderr);
        assert.doesNotMatch(result.stdout,/"project":/);
    }
    await write('modules/invalid/module.laoban.yaml','false');
    let result=await run(deep,'admin','modules','-m','^hello$','--json');assert.notEqual(result.status,0);assert.match(result.stderr,/Error: .*modules\/invalid\/module.laoban.yaml/);assert.equal(result.stdout,'');
    await write('modules/invalid/module.laoban.yaml','name: hello');
    result=await run(deep,'admin','components','-m','^other$','--json');assert.notEqual(result.status,0);assert.match(result.stderr,/Duplicate module name/);assert.equal(result.stdout,'');
});

test('incomplete marker warning goes to stderr, JSON stays machine readable, no fallback to ancestor',async t=>{
    const {project}=await fixture(t);
    const child=join(project,'incomplete');await mkdir(join(child,'.laoban'),{recursive:true});
    const result=await run(child,'admin','modules','--json');
    assert.match(result.stderr,/Warning: Missing workspace configuration/);
    assert.deepEqual(json(result).project,{name:'incomplete',description:null,directory:'.',shared:false,components:[],projects:[]});
});
