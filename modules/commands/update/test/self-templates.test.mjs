import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,cp,readFile,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,posix} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createRequire} from 'node:module';
import {runCli} from '../test-support/cli-fixture.mjs';
const require=createRequire(import.meta.url);
const {parse}=require('yaml');
const {publicationManifest}=require('../../../capabilities/execution/src/publication');
const {localModuleSource}=require('@laoban/module-discovery/local');
const {localFileAccess,readLocalDirectoryEntries,readLocalTextFile}=require('@laoban/filesystem-local');
const {walkProjectFilesWith}=require('@laoban/directory-walker-local').createLocalWalker(readLocalDirectoryEntries,readLocalTextFile);
const {standardFileFormats}=require('@laoban/config-discovery');
const {yamlFileFormat}=require('@laoban/yaml-format');
const {valueOrThrow}=require('@laoban/errors');
const source=localModuleSource(localFileAccess,walkProjectFilesWith,standardFileFormats(yamlFileFormat));
const workspace=fileURLToPath(new URL('../../../../',import.meta.url));
const read=async p=>(p.endsWith('.yaml')?parse:JSON.parse)(await readFile(p,'utf8'));

test('self-hosted templates regenerate every manifest and compiler config, preserve dependencies and are idempotent',async t=>{
    const root=await mkdtemp(join(tmpdir(),'laoban-self-templates-'));
    t.after(()=>rm(root,{recursive:true,force:true}));
    await mkdir(join(root,'.laoban'));
    for(const name of ['laoban.yaml','components.yaml','version.yaml','bundles','templates'])
        await cp(join(workspace,'.laoban',name),join(root,'.laoban',name),{recursive:true});
    const folders=valueOrThrow(await source.findModuleFiles(workspace)).map(file=>posix.dirname(file));
    const expected=new Map();
    for(const directory of folders){
        await mkdir(join(root,directory),{recursive:true});
        const meta=join(directory,'module.laoban.yaml');
        await cp(join(workspace,meta),join(root,meta));
        const descriptor=parse(await readFile(join(root,meta),'utf8'));
        assert.equal(descriptor.template,'typescript');
        for(const file of ['package.json','tsconfig.json'])
            expected.set(join(directory,file),await read(join(workspace,directory,file)));
        const pkg=expected.get(join(directory,'package.json'));
        for(const [field,links] of [['dependencies','links'],['devDependencies','devLinks'],['peerDependencies','peerLinks']]){
            const internal=Object.fromEntries((descriptor[links]??[]).map(n=>[n,'workspace:*']));
            const authored=descriptor.contributions?.['package.json']?.[field]??{};
            assert.deepEqual(pkg[field]??{},{...internal,...authored},directory+' '+field);
        }
    }
    expected.set('package.json',await read(join(workspace,'package.json')));
    expected.set('pnpm-workspace.yaml',await read(join(workspace,'pnpm-workspace.yaml')));
    const update=async(...args)=>{
        const result=await runCli(root,['update','--json',...args]);
        assert.equal(result.status,0,result.stderr);return JSON.parse(result.stdout);
    };
    const preview=await update('--dry-run');
    assert.equal(preview.modules.flatMap(m=>m.files).length,expected.size);
    assert.ok(preview.modules.flatMap(m=>m.files).every(f=>f.action==='create'));
    await update();
    for(const [path,contents] of expected)assert.deepEqual(await read(join(root,path)),contents,path);
    const everyUnchanged=plan=>assert.ok(plan.modules.flatMap(m=>m.files).every(f=>f.action==='unchanged'));
    everyUnchanged(await update('--dry-run'));everyUnchanged(await update());
    const example=folders.find(f=>f.endsWith('/errors'));
    await writeFile(join(root,example,'package.json'),'{}');
    const repair=await update();
    assert.deepEqual(repair.modules.flatMap(m=>m.files.filter(f=>f.action==='replace').map(f=>join(m.directory,f.target))),[join(example,'package.json')]);
    everyUnchanged(await update('--dry-run'));
    const versionBefore=await readFile(join(root,'.laoban/version.yaml'),'utf8');
    const sourceBefore=new Map(await Promise.all(folders.map(async directory=>{
        const path=join(directory,'package.json');return [path,await readFile(join(root,path),'utf8')];
    })));
    const versionPreview=await update('--set-version','3.0.0','--dry-run');
    assert.equal(versionPreview.version.to,'3.0.0');
    assert.equal(await readFile(join(root,'.laoban/version.yaml'),'utf8'),versionBefore);
    for(const [path,bytes] of sourceBefore)assert.equal(await readFile(join(root,path),'utf8'),bytes,path);
    for(const [version,tag] of [['3.0.0','latest'],['3.0.0-alpha.1','next'],['3.0.0-beta.1','next'],['3.0.0-rc.1','next'],['3.0.0+build-with-dashes','latest']]){
        await update('--set-version',version);
        assert.equal((await read(join(root,'package.json'))).version,version);
        assert.deepEqual(await read(join(root,'pnpm-workspace.yaml')),{...expected.get('pnpm-workspace.yaml'),tag});
        for(const directory of folders){
            const path=join(directory,'package.json');
            const pkg=await read(join(root,path));
            assert.deepEqual(pkg,expected.get(path),path);
            assert.equal(await readFile(join(root,path),'utf8'),sourceBefore.get(path),path);
            assert.equal(pkg.publishConfig.tag,undefined,path);
            // The release artifact derives the tag without changing source files.
            const release=publicationManifest(pkg,version);
            if(pkg.private){assert.ok(release.errors, 'Private workflow package must not be publishable');continue;}
            assert.ok(!release.errors,release.errors?.join('\n'));
            assert.equal(release.value.publishConfig.tag,tag);
        }
        everyUnchanged(await update('--dry-run'));
    }
});
