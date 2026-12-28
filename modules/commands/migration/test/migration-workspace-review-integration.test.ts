import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,rm,access} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';

const {runCli}=require('../test-support/cli-fixture.mjs') as {
    runCli:(root:string,args:string[])=>Promise<{status:number;stdout:string;stderr:string}>;
};

test('workspace review preserves ordered warnings and dry-run safety; real migration retains the warned files',async t=>{
    const root=await mkdtemp(join(tmpdir(),'laoban-workspace-review-'));
    t.after(()=>rm(root,{recursive:true,force:true}));
    const put=async(path:string,contents:string)=>{
        await mkdir(dirname(join(root,path)),{recursive:true});await writeFile(join(root,path),contents);
    };
    const manifest=JSON.stringify({name:'demo',private:true,packageManager:'yarn@4.19.0',
        scripts:{z:'yarn run build',laoban:'echo legacy',a:'laoban update',keep:'node index.js'},
        dependencies:{moduleA:'^1.0.0'},devDependencies:{moduleA:'workspace:*'}});
    await put('laoban.json','{}');
    await put('.laoban/laoban.yaml','name: demo\n');
    await put('package.json',manifest);
    await put('modules/a/module.laoban.yaml','name: moduleA\nlanguage: typescript\n');
    const artifacts=['pnpm-lock.yaml','.npmrc','.yarnrc.yml','package-lock.json','yarn.lock'];
    for(const path of artifacts)await put(path,'# retained '+path+'\n');
    const run=async(...args:string[])=>{
        const result=await runCli(root,['admin','migration','package-manager','--pnpm-version','11.25.0','--json',...args]);
        assert.equal(result.status,0,result.stderr);
        return JSON.parse(result.stdout) as {warnings:string[];reviewScripts:string[];dryRun:boolean};
    };
    const preview=await run('--dry-run');
    assert.equal(preview.dryRun,true);
    assert.deepEqual(preview.reviewScripts,['a','laoban','z']);
    const reviewStart=preview.warnings.findIndex(w=>w.startsWith('No V2 version configuration'));
    assert.notEqual(reviewStart,-1);
    assert.deepEqual(preview.warnings.slice(reviewStart),[
        'No V2 version configuration; root version and tag are retained as literal values. Add version/releaseTag injections if versioning is introduced.',
        'Root scripts retained unchanged; review Yarn and legacy Laoban invocations: a, laoban, z',
        'Root dependencies on converted modules retained; review workspace: links: dependencies.moduleA',
        'yarn.lock retained for rollback; no lockfile imported or generated.',
        'package-lock.json retained for rollback; no lockfile imported or generated.',
        '.yarnrc.yml retained unchanged; review registry, authentication and package manager settings.',
        '.npmrc retained unchanged; review registry, authentication and package manager settings.',
        'Existing pnpm lockfile retained; check it against regenerated manifests before installation.',
        'Module package manifests are not edited here; run Laoban 2 update to generate workspace:* links before pnpm install.'
    ]);
    assert.equal(await readFile(join(root,'package.json'),'utf8'),manifest);
    await assert.rejects(access(join(root,'pnpm-workspace.yaml')));
    const real=await run();
    assert.deepEqual(real.warnings,preview.warnings);assert.deepEqual(real.reviewScripts,preview.reviewScripts);assert.equal(real.dryRun,false);
    for(const path of artifacts)assert.equal(await readFile(join(root,path),'utf8'),'# retained '+path+'\n');
});

test('template source comparison rejects a differing existing document before changing root metadata',async t=>{
    const root=await mkdtemp(join(tmpdir(),'laoban-workspace-conflict-'));
    t.after(()=>rm(root,{recursive:true,force:true}));
    const catalogue='.laoban/custom';
    const project='name: demo\ntemplates: custom\n',manifest='{"name":"demo"}',existing='{"name":"other"}';
    await mkdir(join(root,catalogue,'workspace'),{recursive:true});
    await writeFile(join(root,'laoban.json'),'{}');
    await writeFile(join(root,'.laoban/laoban.yaml'),project);
    await writeFile(join(root,'package.json'),manifest);
    await writeFile(join(root,catalogue,'workspace','package.json'),existing);
    const result=await runCli(root,['admin','migration','package-manager','--pnpm-version','11.25.0','--json']);
    assert.notEqual(result.status,0);
    assert.match(result.stderr,/Existing workspace template differs; leaving untouched: \.laoban\/custom\/workspace\/package\.json/);
    assert.equal(await readFile(join(root,'package.json'),'utf8'),manifest);
    assert.equal(await readFile(join(root,'.laoban/laoban.yaml'),'utf8'),project);
    assert.equal(await readFile(join(root,catalogue,'workspace','package.json'),'utf8'),existing);
    await assert.rejects(access(join(root,'pnpm-workspace.yaml')));
    await assert.rejects(access(join(root,catalogue,'workspace','template.yaml')));
});
