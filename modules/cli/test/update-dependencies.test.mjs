import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile,access} from 'node:fs/promises';
import {join} from 'node:path';
import {run,json,fixture,state,readVersion} from '../test-support/update-fixture.mjs';
import {runCli} from '../test-support/cli-fixture.mjs';

test('update validates the whole dependency graph before any write, even for unselected or untemplated modules',async t=>{
    const {root,write}=await fixture(t);
    await write('.laoban/laoban.yaml',{name:'example',template:'root',templates:{base:'templates/base.yaml',root:'templates/root.yaml'}});
    await write('.laoban/templates/root.yaml',{language:'typescript',files:[{file:'root-package',target:'package.json',parse:'json',inject:[{from:'version',to:'version'}]}]});
    await write('.laoban/templates/root-package',{private:true});
    await write('.laoban/version.yaml',state('1.2.3'));
    await write('package.json','{"private":true,"version":"1.2.3"}\n');
    await write('a/managed.txt','original contents');
    await write('a/keep.txt','authored contents');
    await write('b/module.laoban.yaml',{name:'b',template:'base',links:['missing'],devLinks:['missing-dev'],peerLinks:['missing']});
    await write('legacy/module.laoban.yaml',{name:'legacy',language:'typescript',peerLinks:['missing-peer']});
    const rootManifest=await readFile(join(root,'package.json'));
    const originalVersion=await readFile(join(root,'.laoban/version.yaml'));
    const graph=await runCli(root,['admin','module-graph','--no-reduction','--module','^a$','--json']);
    assert.notEqual(graph.status,0);assert.equal(graph.stdout,'');
    assert.match(graph.stderr,/Unknown dependency "missing" \(links, peerLinks\) in module "b"/);
    assert.match(graph.stderr,/Unknown dependency "missing-dev" \(devLinks\) in module "b"/);
    assert.match(graph.stderr,/Unknown dependency "missing-peer" \(peerLinks\) in module "legacy"/);
    // A missing target anywhere is an error even if selected modules themselves are valid.
    for(const [cwd,flags] of [
        [root,[]],[join(root,'a'),[]],[root,['--module','^a$']],[root,['--folder','^a$']],
        [root,['--component','no-such-component']],[join(root,'a'),['--all']],[root,['--minor']]
    ])for(const dry of [[],['--dry-run']]){
        const result=await run(cwd,'--json',...flags,...dry);
        assert.notEqual(result.status,0,JSON.stringify({cwd,flags,dry}));
        assert.equal(result.stdout,'');
        assert.equal(result.stderr,graph.stderr,'use the graph diagnostic without inventing another validator');
        assert.deepEqual(await readFile(join(root,'package.json')),rootManifest);
        assert.deepEqual(await readFile(join(root,'.laoban/version.yaml')),originalVersion);
        assert.equal(await readFile(join(root,'a/managed.txt'),'utf8'),'original contents');
        assert.equal(await readFile(join(root,'a/keep.txt'),'utf8'),'authored contents');
        await assert.rejects(access(join(root,'a/src')));
        await assert.rejects(access(join(root,'b/managed.txt')));
    }
    // Fix the authored metadata, without changing or bypassing the update command.
    await write('b/module.laoban.yaml',{name:'b',template:'base',links:['a'],devLinks:['legacy'],peerLinks:['a']});
    await write('legacy/module.laoban.yaml',{name:'legacy',language:'typescript'});
    json(await run(root,'--minor','--json'));
    assert.deepEqual(await readVersion(root),state('1.3.0'));
    assert.equal(JSON.parse(await readFile(join(root,'package.json'),'utf8')).version,'1.3.0');
    assert.equal(await readFile(join(root,'a/managed.txt'),'utf8'),'module: a\n');
});

test('valid links resolve against unselected modules and cycles remain legal in the module graph',async t=>{
    const {root,write}=await fixture(t);
    await write('.laoban/templates/base.yaml',{language:'typescript',files:[{file:'package-template',target:'package.json',parse:'json'}]});
    await write('.laoban/templates/package-template',{private:true});
    await write('a/module.laoban.yaml',{name:'a',template:'base',links:['b'],devLinks:['legacy'],peerLinks:['b']});
    await write('b/module.laoban.yaml',{name:'b',template:'base',links:['a']});
    await write('legacy/package.json',{name:'legacy',private:true});
    const preview=json(await run(join(root,'a'),'--dry-run','--json'));
    assert.deepEqual(preview.modules.map(m=>m.name),['a']);
    await assert.rejects(access(join(root,'a/package.json')));
    json(await run(join(root,'a'),'--json'));
    const manifest=JSON.parse(await readFile(join(root,'a/package.json'),'utf8'));
    assert.deepEqual(manifest.dependencies,{b:'workspace:*'});
    assert.deepEqual(manifest.devDependencies,{legacy:'workspace:*'});
    assert.deepEqual(manifest.peerDependencies,{b:'workspace:*'});
    await assert.rejects(access(join(root,'b/package.json')));
    const again=json(await run(root,'--module','^a$','--json'));
    assert.equal(again.modules[0].files[0].action,'unchanged');
});
