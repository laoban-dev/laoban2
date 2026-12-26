import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,readFile,writeFile,rm,readdir,stat} from 'node:fs/promises';
import {join} from 'node:path';
import {fixture} from '../test-support/init-fixture.mjs';

test('initialised demos contain their actual templates and can regenerate managed files safely',async t=>{
    const {root,success}=await fixture(t);
    for(const [demo,folder,template,target] of [
        ['typescript','modules/domain','library','package.json'],
        ['java','modules/app','maven','pom.xml'],
        ['react','modules/web','react','index.html']
    ]){
        const dir=join(root,demo);
        await success('init','--demo',demo,'--directory',root);
        const generated=join(dir,folder,target);
        const metadata=join(dir,folder,'module.laoban.yaml');
        const before=await readFile(metadata);
        assert.ok((await stat(join(dir,'.laoban','templates',template,'template.yaml'))).isFile());
        await assert.rejects(stat(generated),{code:'ENOENT'});
        const preview=JSON.parse(await success('update','--directory',dir,'--dry-run','--json'));
        assert.ok(preview.modules.flatMap(m=>m.files).some(f=>f.target===target&&f.action==='create'));
        await assert.rejects(stat(generated),{code:'ENOENT'});
        await success('update','--directory',dir);
        const original=await readFile(generated,'utf8');
        await writeFile(generated,'old contents');
        await success('update','--directory',dir);
        assert.equal(await readFile(generated,'utf8'),original);
        if(demo==='typescript'){
            const pkg=JSON.parse(await readFile(generated,'utf8'));
            assert.equal(pkg.name,'@demo/domain');assert.equal(pkg.dependencies['@demo/utilities'],'workspace:*');
        }
        if(demo==='java')assert.match(await readFile(generated,'utf8'),/<artifactId>app<\/artifactId>/);
        const repeated=JSON.parse(await success('update','--directory',dir,'--dry-run','--json'));
        assert.ok(repeated.modules.flatMap(m=>m.files).every(f=>f.action==='unchanged'));
        assert.deepEqual(await readFile(metadata),before);
        if(demo!=='java'){
            const manifest=join(dir,folder,'package.json');
            const workspaceConfig=join(demo==='typescript'?dir:join(dir,folder),'pnpm-workspace.yaml');
            assert.equal(JSON.parse(await readFile(manifest,'utf8')).publishConfig.tag,undefined);
            assert.match(await readFile(workspaceConfig,'utf8'),/^tag: latest\r?$/m);
            const originalManifest=await readFile(manifest,'utf8');
            await success('update','--directory',dir,'--alpha');
            assert.equal(await readFile(manifest,'utf8'),originalManifest);
            assert.match(await readFile(workspaceConfig,'utf8'),/^tag: next\r?$/m);
            await success('update','--directory',dir,'--release');
            assert.equal(await readFile(manifest,'utf8'),originalManifest);
            assert.match(await readFile(workspaceConfig,'utf8'),/^tag: latest\r?$/m);
            const env=join(dir,folder,'.env');assert.match(await readFile(env,'utf8'),/^NPM_TOKEN=\r?$/m);
            await writeFile(env,'NPM_TOKEN=fixture-placeholder\n');
            await success('update','--directory',dir);assert.equal(await readFile(env,'utf8'),'NPM_TOKEN=fixture-placeholder\n');
            const publish=JSON.parse(await success('publishPackages','--build','--directory',dir,'--dry-run','--json'));
            assert.ok(!publish.nodes.some(n=>n.action.executor==='npm-publish'&&n.action.command!=='validate-git'));
            await writeFile(metadata,before.toString().replace('publish: false','publish: true')+'\ncontributions:\n  package.json:\n    private: false\n');
            await success('update','--directory',dir);
            const enabled=JSON.parse(await success('publishPackages','--build','--directory',dir,'--dry-run','--json'));
            assert.ok(enabled.nodes.some(n=>n.action.executor==='npm-publish'&&n.action.command==='pnpm publish --ignore-scripts --no-git-checks'));
        }
        assert.ok(JSON.parse(await success('check','--directory',dir,'--build','--dry-run','--json')).nodes.length>0);
    }
});
