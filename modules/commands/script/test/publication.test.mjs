import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile, readdir} from 'node:fs/promises';
import {join} from 'node:path';
import {parse, root, read, planForWithToken, reachable, parseVersionForPlan} from '../test-support/publication-fixture.mjs';

test('publication manifests retain development exports but package only production entry points',async()=>{
    const master=await read(join(root,'package.json'));assert.equal(master.private,true);
    assert.equal(master.version,parse(await readFile(join(root,'.laoban','version.yaml'),'utf8')).version);
    const folders=[join(root,'modules','cli')];
    for(const group of ['capabilities','config','utils','commands']){
        const base=join(root,'modules',group);
        for(const entry of await readdir(base,{withFileTypes:true}))if(entry.isDirectory())folders.push(join(base,entry.name));
    }
    const packages=await Promise.all(folders.map(d=>read(join(d,'package.json'))));
    const names=new Set(packages.map(p=>p.name));
    for(const pkg of packages){
        assert.equal(pkg.private,pkg.name==='@laoban/command-workflows',pkg.name);assert.equal(pkg.version,'0.0.0');
        assert.equal(pkg.publishConfig.access,'public');assert.equal(pkg.publishConfig.tag,undefined);
        assert.equal(pkg.publishConfig.registry,'https://registry.npmjs.org/');
        assert.equal(pkg.publishConfig.directory,'dist');assert.equal(pkg.publishConfig.linkDirectory,false);
        for(const [key,entry] of Object.entries(pkg.exports)){
            assert.ok(entry.development.startsWith('./src/'));
            const {development,...production}=entry;
            assert.ok(production.default.startsWith('./dist/'));assert.ok(production.types.startsWith('./dist/'));
        }
        for(const [name,version] of Object.entries(pkg.dependencies??{}))if(version.startsWith('workspace:'))assert.ok(names.has(name),name);
        assert.ok(pkg.files.every(file=>file.startsWith('dist/')));
        assert.equal(pkg.files.includes('dist/demos'),pkg.name==='@laoban/node-init',pkg.name);
    }
});

test('release lifecycle validates before committing, pushes before publishing, tags before cleanup',()=>{
    const plan=planForWithToken('publish'), commands=plan.nodes.map(n=>n.action.command);
    const version='v'+parseVersionForPlan(commands);
    assert.deepEqual(commands,[
        'pnpm --silent laoban admin metrics check --record',
        'git --git-dir=.git --work-tree=. symbolic-ref --quiet HEAD',
        'git fetch --tags origin',
        'git show-ref --verify --quiet refs/tags/'+version+' && echo Release tag already exists: '+version+' && exit 1 || exit 0',
        'pnpm --silent laoban publishPackages --build --dry-run',
        'pnpm --silent laoban cleanupRelease --build --dry-run',
        'pnpm --silent laoban preparePublish --build',
        'git add -A',
        'git diff --cached --quiet || git commit -m "Release '+version.slice(1)+'"',
        'git push origin HEAD',
        'pnpm --silent laoban publishPackages --build',
        'git tag -a '+version+' -m "Release '+version.slice(1)+'"',
        'git push origin refs/tags/'+version,
        'pnpm --silent laoban cleanupRelease --build'
    ]);
    assert.ok(plan.nodes.every(n=>n.target.scope==='workspace'&&n.action.stopOnError));
    assert.ok(plan.nodes.slice(0,6).every(n=>n.action.quiet===true));
    assert.ok(plan.nodes.slice(6).every(n=>!n.action.quiet));
    for(let i=1;i<plan.nodes.length;i++)assert.ok(reachable(plan,plan.nodes[i].id,plan.nodes[i-1].id));
});
