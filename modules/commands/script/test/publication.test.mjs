import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {join,posix} from 'node:path';
import {createRequire} from 'node:module';
import {parse, root, read, planForWithToken, reachable, parseVersionForPlan} from '../test-support/publication-fixture.mjs';
const require=createRequire(import.meta.url);
const {localModuleSource}=require('@laoban/module-discovery/local');
const {localFileAccess,readLocalDirectoryEntries,readLocalTextFile}=require('@laoban/filesystem-local');
const {walkProjectFilesWith}=require('@laoban/directory-walker-local').createLocalWalker(readLocalDirectoryEntries,readLocalTextFile);
const {standardFileFormats}=require('@laoban/config-discovery');
const {yamlFileFormat}=require('@laoban/yaml-format');
const {valueOrThrow}=require('@laoban/errors');
const source=localModuleSource(localFileAccess,walkProjectFilesWith,standardFileFormats(yamlFileFormat));

test('publication manifests retain development exports but package only production entry points',async()=>{
    const master=await read(join(root,'package.json'));assert.equal(master.private,true);
    assert.equal(master.version,parse(await readFile(join(root,'.laoban','version.yaml'),'utf8')).version);
    const folders=valueOrThrow(await source.findModuleFiles(root)).map(file=>join(root,posix.dirname(file)));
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
        assert.equal(pkg.files.includes('dist/gui'),pkg.name==='@laoban/gui',pkg.name);
    }
});

test('release lifecycle validates before committing, pushes before publishing, tags before cleanup',()=>{
    const plan=planForWithToken('publish'), commands=plan.nodes.map(n=>n.action.command);
    const version='v'+parseVersionForPlan(commands);
    assert.deepEqual(commands,[
        'preflight-git',
        'git fetch --no-tags origin "refs/tags/v*:refs/tags/v*"',
        'git show-ref --verify --quiet refs/tags/'+version+' && echo Release tag already exists: '+version+' && exit 1 || exit 0',
        'pnpm --silent laoban admin metrics check --record',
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
