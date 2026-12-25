import * as nodePaths from 'node:path';
const testPaths={...nodePaths,windowsIsAbsolute:nodePaths.win32.isAbsolute};
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
const testFormats=require('@laoban/config-discovery').standardFileFormats(require('@laoban/yaml-format').yamlFileFormat);
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm,realpath} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,dirname} from 'node:path';
const {valueOrThrow}=require('@laoban/errors');

const {
    parseModule, dependencyLabels, discoverModules, parseProject, parseComponentDefinitions, groupComponents, componentLanguages,
    compileSelection, matchesOwnedModule, projectView, validateModuleNames
}=require('../src/index');

const {localModuleSource:createModuleSource,createLocalModuleServices}=require('../src/local');
const {localFileAccess,readLocalDirectoryEntries,readLocalTextFile}=require('@laoban/filesystem-local');
const {walkProjectFilesWith}=require('@laoban/directory-walker-local').createLocalWalker(readLocalDirectoryEntries,readLocalTextFile);
const {discoverLocalProject}=createLocalModuleServices(localFileAccess,walkProjectFilesWith,testFormats);
const localModuleSource=()=>createModuleSource(localFileAccess,walkProjectFilesWith,testFormats);

const ok=valueOrThrow;
const failed=(result,pattern)=>assert.match(result.errors?.join('\n')??'',pattern);
const parse=(doc,file='module.laoban.yaml')=>ok(parseModule(file,doc));

test('Haskell module parsing: authored knowledge preserved, root module, missing and malformed metadata',()=>{
    const authored={name:'hello',language:'typescript',component:'example',demo:true};
    const parsed=parse(authored,'modules/hello/module.laoban.yaml');
    assert.equal(parsed.directory,'modules/hello');assert.equal(parsed.name,'hello');assert.equal(parsed.language,'typescript');
    assert.equal(parsed.component,'example');assert.equal(parsed.authored,authored);
    const inherited=parse({name:'root',template:'typescript'});
    assert.equal(inherited.directory,'.');assert.equal(inherited.language,null);
    for(const bad of [false,{},[],{name:' '},{name:'wrong',language:1},{name:'wrong',component:null},{name:'wrong',description:false},{name:'wrong',language:' '}])
        failed(parseModule('module.laoban.yaml',bad),/module.laoban.yaml/);
});

test('Haskell dependency parsing: typed independent sets, scoped names, duplicate labels, exact case and authored order',()=>{
    const absent=parse({name:'@example/main'});
    assert.equal(absent.name,'@example/main');
    assert.deepEqual(absent.dependencies,{links:new Set(),devLinks:new Set(),peerLinks:new Set()});
    assert.deepEqual(dependencyLabels(absent.dependencies),new Map());
    const links=['other','@example/core','other'];
    const mod=parse({name:'@example/main',links,devLinks:['other','dev'],peerLinks:['other','peer']});
    assert.deepEqual(mod.dependencies,{links:new Set(['other','@example/core']),devLinks:new Set(['dev','other']),peerLinks:new Set(['other','peer'])});
    assert.deepEqual(dependencyLabels(mod.dependencies),new Map([['@example/core',new Set(['links'])],['dev',new Set(['devLinks'])],['other',new Set(['links','devLinks','peerLinks'])],['peer',new Set(['peerLinks'])]]));
    assert.deepEqual(mod.authored.links,links);
    assert.deepEqual(parse({name:'x',links:[],devLinks:[],peerLinks:[]}).dependencies,absent.dependencies);
    assert.deepEqual(parse({name:'x',links:['Core','core']}).dependencies.links,new Set(['Core','core']));
});
for(const field of ['links','devLinks','peerLinks']) test('Haskell malformed ' + field + ' declarations',()=>{
    for(const bad of [null,false,2,'scalar',{},['valid',false],[''],['   '],[null],[3],[{}],[['nested']]])
        failed(parseModule('src/module.laoban.yaml',{name:'x',[field]:bad}),new RegExp('src/module.laoban.yaml.*\\$\\.'+field));
});

test('Haskell independently discovered failures and warnings accumulate in deterministic path order',async()=>{
    const source={findModuleFiles:async()=>({value:['b/module.laoban.yaml','a/module.laoban.yaml'],warnings:['discovery warning']}),
        readModuleDocument:async()=>({value:false})};
    const result=await discoverModules(testPaths,source,'root');
    assert.equal(result.errors.length,2);assert.match(result.errors[0],/a\/module.laoban.yaml/);assert.match(result.errors[1],/b\/module.laoban.yaml/);
    assert.deepEqual(result.warnings,['discovery warning']);
    const malformed=await discoverModules(testPaths,{...source,readModuleDocument:async file=>file.includes('a'+(process.platform==='win32'?'\\':'/')+'module.laoban.yaml')
        ? {value:{name:'a',links:null},warnings:['a warning']} : {value:{name:'b',peerLinks:[false]},warnings:['b warning']}},'root');
    assert.equal(malformed.errors.length,2);failed(malformed,/a\/module.laoban.yaml.*\$\.links/);failed(malformed,/b\/module.laoban.yaml.*\$\.peerLinks/);
    assert.deepEqual(malformed.warnings,['discovery warning','a warning','b warning']);
});

test('Haskell project parsing: default identity, root description, parents distinct from child projects',()=>{
    const directory=join('some','project-root');
    const fallback=ok(parseProject(testPaths,directory,{}));assert.equal(fallback.identity.name,'project-root');assert.equal(fallback.identity.description,null);
    const named=ok(parseProject(testPaths,directory,{name:'named',description:'example',parents:['not-a-child'],projects:['child']}));
    assert.deepEqual(named.identity,{name:'named',description:'example',directory});assert.deepEqual(named.references,['child']);
    assert.deepEqual(ok(parseProject(testPaths,directory,{parents:['not-a-child']})).references,[]);
    for(const bad of [false,{name:' '},{name:false},{description:true},{projects:'child'},{projects:[' ']}])
        failed(parseProject(testPaths,directory,bad),/laoban.yaml/);
});

test('Haskell component definitions: metadata retained, membership derived, languages and members sorted, unassigned last',()=>{
    const definitions=ok(parseComponentDefinitions('components.yaml',{example:{description:'Example capability',purpose:'Keep metadata',dependsOn:['utils']},unused:{description:'No modules'}}));
    assert.equal(definitions.get('example').authored.purpose,'Keep metadata');
    const members=[parse({name:'z',component:'example',language:'typescript'}),parse({name:'a',component:'example',language:'java'}),
        parse({name:'m',component:'example',language:'typescript'}),parse({name:'not-resolved',component:'example'}),parse({name:'u'}),parse({name:'other',component:'zeta'})];
    const grouped=groupComponents(definitions,members);
    assert.deepEqual(grouped.map(c=>c.name),['example','zeta',null]);
    assert.equal(grouped[0].description,'Example capability');assert.deepEqual(componentLanguages(grouped[0]),['java','typescript']);
    assert.deepEqual(grouped[0].modules.map(m=>m.name),['a','m','not-resolved','z']);assert.equal(grouped[1].description,null);
    assert.deepEqual(groupComponents(definitions,[]),[]);
    for(const bad of [false,{example:true},{example:{description:false}},{' ':{}}])failed(parseComponentDefinitions('components.yaml',bad),/components.yaml/);
});

test('selectors intersect, case-sensitive exact regex, folder paths portable, unknown ownership never matches, root survives empty',()=>{
    const identity={name:'example-root',description:null,directory:'root'};
    const member=parse({name:'first',component:'alpha'},'modules/domain/module.laoban.yaml');
    const matches=opts=>matchesOwnedModule(ok(compileSelection(opts)),identity,member);
    assert.ok(matches({module:'^first$',component:'^alpha$',project:'root$',folder:'^modules/domain$'}));
    for(const opts of [{module:'FIRST'},{component:'utils'},{project:'^other$'},{folder:'^domain$'},{module:'first',component:'utils'}])assert.equal(matches(opts),false);
    assert.equal(matchesOwnedModule(ok(compileSelection({component:'.*'})),identity,parse({name:'u'})),false);
    const invalid=compileSelection({module:'[',folder:'('});failed(invalid,/--module: invalid regex/);failed(invalid,/--folder: invalid regex/);
    const project={definition:{identity,references:[]},componentDefinitions:new Map(),modules:[member]};
    assert.deepEqual(projectView(project,ok(compileSelection({module:'^FIRST$'}))),{identity,components:[]});
});

test('name validation sees all modules, unresolved endpoints allowed until 4b',()=>{
    const a=parse({name:'a',links:['unknown']},'a/module.laoban.yaml'), duplicate=parse({name:'a'},'b/module.laoban.yaml');
    assert.deepEqual(ok(validateModuleNames(testPaths,'root',[a])),[a]);
    const result=validateModuleNames(testPaths,'root',[a,duplicate]);
    failed(result,/Duplicate module name "a"/);failed(result,/a[\\/]module.laoban.yaml/);failed(result,/b[\\/]module.laoban.yaml/);
});

async function fixture(t) {
    const root=await mkdtemp(join(tmpdir(),'laoban-modules-'));t.after(()=>rm(root,{recursive:true,force:true}));
    const write=async(relative,text)=>{const file=join(root,relative);await mkdir(dirname(file),{recursive:true});await writeFile(file,text);};
    return {root,write};
}
test('Haskell native module discovery: ignored files, child markers, root module, stable paths and authored language',async t=>{
    const {root,write}=await fixture(t);
    await write('.laoban/laoban.yaml','{}');await write('.gitignore','ignored/\n');
    await write('module.laoban.yaml','name: root-module');
    await write('modules/hello/module.laoban.yaml','name: hello\nlanguage: typescript\ncomponent: example');
    await write('modules/backend/module.laoban.yaml','name: backend\ntemplate: haskell\ncomponent: server');
    await write('ignored/invalid/module.laoban.yaml','false');await write('node_modules/invalid/module.laoban.yaml','false');
    await write('child/modules/other/module.laoban.yaml','name: other\nlanguage: java');await mkdir(join(root,'child','.laoban'));
    await mkdir(join(root,'modules','hello','src'));
    const modules=ok(await discoverModules(testPaths,localModuleSource(),await realpath(root)));
    assert.deepEqual(modules.map(m=>m.directory),['.','modules/backend','modules/hello']);
    assert.deepEqual(modules.map(m=>m.name),['root-module','backend','hello']);
    assert.deepEqual(modules.map(m=>m.language),[null,null,'typescript']);
    const owning=ok(await discoverLocalProject(join(root,'modules','hello','src')));assert.equal(owning.definition.identity.directory,await realpath(root));
    const child=await discoverLocalProject(join(root,'child','modules','other'));
    assert.match(child.warnings[0],/Missing workspace configuration/);assert.deepEqual(ok(child).modules.map(m=>m.name),['other']);
    await write('modules/broken/module.laoban.yaml','name: false');
    failed(await discoverLocalProject(root),/modules\/broken\/module.laoban.yaml/);
});

test('single project acquisition retains child declarations but warns rather than traversing; component metadata and malformed files',async t=>{
    const {root,write}=await fixture(t);
    await write('.laoban/laoban.yaml','name: root\nparents: [not-a-project]\nprojects: [child]');
    await write('.laoban/components.yaml','alpha: {description: Root alpha}\nunused: {}');
    await write('modules/z/module.laoban.yaml','name: z\ncomponent: zeta');
    await write('modules/first/module.laoban.yaml','name: first\ncomponent: alpha');
    await write('modules/second/module.laoban.yaml','name: second\ncomponent: alpha');
    await write('modules/unassigned/module.laoban.yaml','name: unassigned');
    await write('child/.laoban/laoban.yaml','name: child');await write('child/module.laoban.yaml','false');
    const result=await discoverLocalProject(root),project=ok(result);
    assert.match(result.warnings[0],/recursive project composition is not yet supported/);
    assert.deepEqual(project.definition.references,['child']);
    const view=projectView(project,ok(compileSelection({})));
    assert.deepEqual(view.components.map(c=>c.name),['alpha','zeta',null]);
    assert.deepEqual(view.components.map(c=>c.modules.map(m=>m.name)),[['first','second'],['z'],['unassigned']]);
    assert.equal(view.components[0].description,'Root alpha');
    await write('.laoban/components.yaml','alpha: {description: false}');
    const failure=await discoverLocalProject(root);failed(failure,/components.yaml/);assert.match(failure.warnings[0],/recursive project composition/);
});

test('incomplete project warnings survive independent invalid module metadata',async t=>{
    const {root,write}=await fixture(t);await mkdir(join(root,'.laoban'));
    await write('a/module.laoban.yaml','false');await write('b/module.laoban.yaml','name: false');
    const result=await discoverLocalProject(root);assert.equal(result.errors.length,2);assert.match(result.warnings[0],/Missing workspace configuration/);
});

test('module marker directory is portable and independent of the native path dialect',()=>{
    for(const file of ['module.laoban.yaml','a/module.laoban.yaml','a/nested/module.laoban.yaml','a//module.laoban.yaml','/module.laoban.yaml','//module.laoban.yaml','a/','']) {
        assert.equal(ok(parseModule(file,{name:'x'})).directory,nodePaths.posix.dirname(file),file);
    }
});
