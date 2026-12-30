import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,rm} from 'node:fs/promises';
import {join,dirname} from 'node:path';
import {tmpdir} from 'node:os';
import {localFileAccess,readLocalDirectoryEntries,readLocalTextFile} from '@laoban/filesystem-local';
import {createLocalWalker} from '@laoban/directory-walker-local';
import {yamlFileFormat} from '@laoban/yaml-format';
import {standardFileFormats} from '@laoban/config-discovery';
import {valueOrThrow,isErrors} from '@laoban/errors';
import {createLocalModuleServices} from '../src/local';
import {compileSelection,moduleContexts,ownedModules,moduleImpact,parseModule,projectView,resolveModuleScripts} from '../src';
import type {ErrorsOr} from '@laoban/errors';
import type {DocumentObject} from '@laoban/config-discovery';

const walker=createLocalWalker(readLocalDirectoryEntries,readLocalTextFile);
const services=createLocalModuleServices(localFileAccess,walker.walkProjectFilesWith,standardFileFormats(yamlFileFormat));
const paths=localFileAccess.paths;
const failure=<T>(result:ErrorsOr<T>)=>{assert.ok(isErrors(result));return result.errors.join('\n');};
async function fixture(t:import('node:test').TestContext){
    const root=await mkdtemp(join(tmpdir(),'laoban-module-metadata-'));
    t.after(()=>rm(root,{recursive:true,force:true}));
    const put=async(file:string,doc:DocumentObject)=>{
        const dest=join(root,file);await mkdir(dirname(dest),{recursive:true});await writeFile(dest,JSON.stringify(doc));
    };
    await put('.laoban/laoban.yaml',{name:'example',parents:['portable'],scripts:{check:{description:'Check'}}});
    await put('.laoban/portable.yaml',{inheritedBy:{value:'${module.role}',equals:'Portable'},properties:{selected:true},scripts:{check:'echo ${module.settings.mode}'}});
    await put('.laoban/components.yaml',{core:{description:'Capability'},other:{}});
    await put('.laoban/defaults/base.yaml',{component:'core',role:'Portable',settings:{mode:'base',extra:true},tags:['base'],active:true,shared:0});
    await put('.laoban/defaults/left.yaml',{parents:['base'],settings:{mode:'left'},tags:['left'],active:false});
    await put('.laoban/defaults/right.yaml',{parents:['base'],tags:['right'],nullable:null});
    await put('a/module.laoban.yaml',{name:'a',parents:['../.laoban/defaults/left','../.laoban/defaults/right'],settings:{mode:'own'},extra:[0,false,{key:'value'}]});
    await put('b/module.laoban.yaml',{name:'b',parents:['../.laoban/defaults/base'],component:'other',role:'Infrastructure',links:['a']});
    return {root,put};
}

test('one resolved metadata projection feeds discovery, selection, guards, scripts and dependency knowledge',async t=>{
    const {root}=await fixture(t);
    const discovered=valueOrThrow(await services.discoverLocalProject(root));
    const workspace=valueOrThrow(await services.loadLocalWorkspace(root));
    const [a,b]=workspace.projects[0].modules;
    assert.ok(a&&b);
    assert.deepEqual(a.resolved,{name:'a',component:'core',role:'Portable',settings:{mode:'own'},tags:['right'],
        active:false,shared:0,nullable:null,extra:[0,false,{key:'value'}]});
    assert.equal(a.authored.role,undefined);
    assert.equal(a.metadataParents.length,3);
    assert.deepEqual(discovered.modules.map(m=>m.resolved),[a.resolved,b.resolved]);
    assert.equal(b.component,'other');assert.equal(b.role,'Infrastructure');
    assert.deepEqual([...b.dependencies.links],['a']);
    const selected=valueOrThrow(compileSelection({component:'^core$',role:'^Portable$'}));
    assert.deepEqual(projectView(discovered,selected).components.flatMap(c=>c.modules.map(m=>m.name)),['a']);
    const contexts=valueOrThrow(moduleContexts(paths,selected,workspace));
    assert.equal(contexts.length,1);assert.equal(contexts[0]?.variables.module,a.resolved);assert.equal(contexts[0]?.variables.selected,true);
    assert.ok(valueOrThrow(resolveModuleScripts(paths,contexts[0]!)).check);
    const original=JSON.parse(await readFile(join(root,'a/module.laoban.yaml'),'utf8'));
    assert.deepEqual(original,a.authored);
});

test('module parent paths, cycles and guarded parents fail with useful acquisition errors',async t=>{
    const {root,put}=await fixture(t);
    await put('.laoban/defaults/right.yaml',{parents:['missing']});
    assert.match(failure(await services.discoverLocalProject(root)),/right.yaml.*missing/s);
    await put('.laoban/defaults/right.yaml',{parents:['left']});
    await put('.laoban/defaults/left.yaml',{parents:['right']});
    assert.match(failure(await services.loadLocalWorkspace(root)),/Dependency cycle/);
    await put('.laoban/defaults/left.yaml',{inheritedBy:true});
    assert.match(failure(await services.discoverLocalProject(root)),/left.yaml.*cannot use inheritedBy/s);
});

test('metadata parent owned by another module is a shared impact input',async t=>{
    const {root,put}=await fixture(t);
    await put('a/defaults.yaml',{component:'core',role:'Portable'});
    await put('b/module.laoban.yaml',{name:'b',parents:['../a/defaults']});
    const project=valueOrThrow(await services.discoverLocalProject(root));
    const members=ownedModules(root,project.definition.identity,project.modules);
    const impact=valueOrThrow(moduleImpact(paths,root,members,{kind:'paths',baseline:'working-tree',paths:['a/defaults.yaml']}));
    assert.equal(impact.fullValidation,true);assert.deepEqual(impact.affected,['a','b']);
});

test('role is a single nonblank scalar; legacy plural is not an alias',()=>{
    for(const role of [[],['Portable','Application'],null,'',42]){
        const result=parseModule('module.laoban.yaml',{name:'a',role});
        assert.match(failure(result),/module[.]laoban[.]yaml: a:.*single non-empty string.*found.*Set role to one permitted name/);
    }
    assert.match(failure(parseModule('module.laoban.yaml',{name:'a',roles:['adapter']})),/replaced by a single role/);
    assert.equal(valueOrThrow(parseModule('module.laoban.yaml',{name:'a'})).role,null);
});
