import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,readFile,writeFile,rm,readdir,stat} from 'node:fs/promises';
import {join} from 'node:path';
import {fixture} from '../test-support/init-fixture.mjs';

test('initialised demos share the release lifecycle and TypeScript/React supply preparation, publication, verification and cleanup',async t=>{
    const {root,success}=await fixture(t);
    await success('init','--all','--directory','release-demos');
    const base=join(root,'release-demos');
    const common=await readFile(join(base,'typescript','.laoban','bundles','common.yaml'),'utf8');
    for(const demo of ['java','react','standard']){
        const other=await readFile(join(base,demo,'.laoban','bundles','common.yaml'),'utf8');
        assert.equal(other.slice(other.indexOf('  # Publication')),common.slice(common.indexOf('  # Publication')));
    }
    for(const demo of ['typescript','react']){
        const directory=join(base,demo);
        const plan=JSON.parse(await success('publish','--directory',directory,'--dry-run','--json'));
        assert.equal(plan.nodes[0].action.command,'preflight-git');
        assert.equal(plan.nodes[0].target.scope,'workspace');
        assert.ok(plan.nodes.some(n=>n.action.command==='laoban preparePublish --build'));
        assert.ok(plan.nodes.some(n=>n.action.command==='laoban publishPackages --build'));
        assert.ok(plan.nodes.every(n=>!n.action.command.includes('verifyPublish')),'publication must not depend on registry visibility');
        assert.equal(plan.nodes.at(-1).action.command,'laoban cleanupRelease --build');
        const prepare=JSON.parse(await success('preparePublish','--build','--directory',directory,'--dry-run','--json'));
        assert.ok(prepare.nodes.some(n=>n.action.command==='laoban check --build'));
        assert.ok(prepare.nodes.every(n=>!n.action.command.includes(' install')));
        const check=JSON.parse(await success('check','--build','--directory',directory,'--dry-run','--json'));
        const initialisers=check.nodes.filter(n=>n.path[0]?.script==='initEnvironment');
        assert.equal(initialisers.length,1);
        assert.equal(initialisers[0].action.command,demo==='typescript'?'pnpm install':'pnpm --dir modules/web install');
        assert.equal(initialisers[0].target.scope,'workspace');
        const cleanup=JSON.parse(await success('cleanupRelease','--directory',directory,'--dry-run','--json'));
        assert.ok(cleanup.nodes.length);assert.ok(cleanup.nodes.every(n=>n.action.command==='rmDir(dist)'));
        const initial=JSON.parse(await success('publishPackages','--build','--directory',directory,'--dry-run','--json'));
        assert.equal(initial.nodes.length,1,'fresh examples should contain only the Git preflight');
        assert.equal(initial.nodes[0].action.command,'validate-git');
        assert.equal(initial.nodes[0].action.executor,'npm-publish');
        assert.equal(initial.nodes[0].target.scope,'workspace');
        const absent=JSON.parse(await success('verifyPublish','--build','--directory',directory,'--dry-run','--json'));
        assert.equal(absent.nodes.length,0,'fresh examples must not verify unpublished packages');
        const folder=demo==='react'?'modules/web':'modules/utilities';
        const marker=join(directory,folder,'module.laoban.yaml');
        const original=await readFile(marker,'utf8');assert.match(original,/publish: false/);
        await writeFile(marker,original.replace(/^publish: false\r?\n/m,''));
        const expected=demo==='react'?['web']:['@demo/utilities'];
        if(demo==='typescript'){
            const domain=join(directory,'modules/domain/module.laoban.yaml');
            await writeFile(domain,(await readFile(domain,'utf8')).replace('publish: false','publish: true'));
            expected.push('@demo/domain');
        }
        const enabled=JSON.parse(await success('publishPackages','--build','--directory',directory,'--dry-run','--json'));
        const checks=enabled.nodes.filter(n=>n.action.command==='validate-git');
        assert.equal(checks.length,1);
        assert.equal(checks[0].action.executor,'npm-publish');
        assert.equal(checks[0].target.scope,'workspace');
        const uploads=enabled.nodes.filter(n=>n.action.command!=='validate-git');
        assert.deepEqual(uploads.map(n=>n.target.module).sort(),expected.sort());
        const dependsOnCheck=(id,seen=new Set())=>id===checks[0].id||
            (!seen.has(id)&&!!seen.add(id)&&enabled.edges.filter(e=>e.from===id).some(e=>dependsOnCheck(e.to,seen)));
        for(const node of uploads){
            assert.equal(node.action.executor,'npm-publish');
            assert.equal(node.action.command,'pnpm publish --ignore-scripts --no-git-checks');
            assert.equal(node.action.stopOnError,true);
            assert.ok(dependsOnCheck(node.id),'publication must depend on Git preflight');
        }
        const verify=JSON.parse(await success('verifyPublish','--build','--directory',directory,'--dry-run','--json'));
        assert.deepEqual(verify.nodes.map(n=>n.target.module).sort(),expected.sort());
        for(const node of verify.nodes){
            assert.match(node.action.command,/npm view .* --prefer-online/);
            assert.equal(node.action.status,true);
        }
        const versionFile=join(directory,'.laoban','version.yaml');
        const versionBefore=await readFile(versionFile);
        const historical=JSON.parse(await success('verifyPublish','--version','1.2.3-alpha.4','--build','--directory',directory,'--dry-run','--json'));
        assert.deepEqual(historical.nodes.map(n=>n.target.module).sort(),expected.sort());
        assert.ok(historical.nodes.every(n=>n.action.command.includes(n.target.module+'@1.2.3-alpha.4"')));
        assert.deepEqual(await readFile(versionFile),versionBefore);
        const prepared=JSON.parse(await success('preparePublish','--build','--directory',directory,'--dry-run','--json'));
        assert.deepEqual(prepared.nodes.filter(n=>n.action.executor==='npm-prepare').map(n=>n.target.module).sort(),expected.sort());
    }
});
