import * as nodePaths from 'node:path';
const testPaths={...nodePaths,windowsIsAbsolute:nodePaths.win32.isAbsolute};
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
const testFormats=require('@laoban/config-discovery').standardFileFormats(require('@laoban/yaml-format').yamlFileFormat);
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, mkdir, writeFile, rm, realpath} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join, dirname, resolve} from 'node:path';
const {valueOrThrow:ok}=require('@laoban/errors');

const {executorSyntax}=require('@laoban/script-config');

const {defaultFunctions}=require('@laoban/template');

const {
    mergeVariables, loadWorkspace, moduleContexts, moduleContextsMatching, projectModuleContexts,
    importantVariables, contextProgramVariables, currentModuleDirectory, resolveModuleScripts, compileSelection, normalPath
}=require('../src/index');

const {createLocalModuleServices}=require('../src/local');
const {localFileAccess,readLocalDirectoryEntries,readLocalTextFile}=require('@laoban/filesystem-local');
const {walkProjectFilesWith}=require('@laoban/directory-walker-local').createLocalWalker(readLocalDirectoryEntries,readLocalTextFile);
const {loadLocalWorkspace,discoverLocalProject}=createLocalModuleServices(localFileAccess,walkProjectFilesWith,testFormats);

const all = ok(compileSelection({}));
const select = options => ok(compileSelection(options));
const marker = s => '$'+'{'+s+'}';
const failed = (result, pattern) => assert.match(result.errors?.join('\n') ?? '', pattern);

test('Haskell Variables monoid: identity, associativity and atomic replacement', () => {
    const cases = [{}, {key:null}, {key:false}, {key:'text'}, {key:{nested:true}}, {key:{other:false}}, {other:1}, {key:[1,2]}];
    for (const a of cases) {
        assert.deepEqual(mergeVariables({},a),a); assert.deepEqual(mergeVariables(a,{}),a);
        for (const b of cases) for (const c of cases)
            assert.deepEqual(mergeVariables(mergeVariables(a,b),c), mergeVariables(a,mergeVariables(b,c)));
    }
    assert.deepEqual(mergeVariables({key:{a:true}},{key:{b:false}}),{key:{b:false}});
    const hostile=JSON.parse('{"__proto__":{"data":true},"constructor":false}');
    assert.deepEqual(mergeVariables({},hostile),hostile);
    assert.equal(Object.getPrototypeOf(mergeVariables({},hostile)),Object.prototype);
});

async function fixture(t) {
    const root = await mkdtemp(join(tmpdir(),'laoban-knowledge-'));
    t.after(()=>rm(root,{recursive:true,force:true}));
    const write = async (name, value) => {
        const path=join(root,name); await mkdir(dirname(path),{recursive:true}); await writeFile(path,JSON.stringify(value));
    };
    await write('.laoban/laoban.yaml',{
        name:'project',description:'Project description',parents:['ts','hs','demo','bootstrap','common'],
        properties:{colour:'root',inherited:true,mode:null,language:'wrong',moduleName:'wrong',moduleDirectory:'wrong',
            project:'wrong',component:'wrong',module:'wrong',laobanDirectory:'wrong',moduleOffset:'wrong',projectOffset:'wrong',releaseTag:'wrong',version:'wrong',shared:'root-override',obj:{b:false}},
        custom:'extra config',scripts:{check:{description:'Check software'}}
    });
    await write('.laoban/common.yaml',{properties:{shared:true,obj:{a:true},mode:'base',inheritFromBase:true}});
    await write('.laoban/ts.yaml',{parents:['common'],inheritedBy:{value:marker('language'),equals:'typescript'},
        properties:{tool:'pnpm',marker:true,customProperty:false},scripts:{check:'pnpm test'}});
    await write('.laoban/hs.yaml',{inheritedBy:{value:marker('language'),equals:'haskell'},properties:{tool:'stack'},scripts:{check:'stack test'}});
    await write('.laoban/demo.yaml',{inheritedBy:marker('module.demo'),properties:{demoEnabled:true}});
    await write('.laoban/bootstrap.yaml',{inheritedBy:{value:marker('marker'),default:false},properties:{badBootstrap:true}});
    await write('.laoban/components.yaml',{example:{name:'not authoritative',description:'Component description',languages:['wrong'],custom:'retained'}, unused:{description:'empty'}});
    await write('module.laoban.yaml',{name:'root-module',template:'typescript'});
    await write('modules/ts/module.laoban.yaml',{name:'ts-module',language:'typescript',component:'example',description:'TS module',demo:true,
        templates:['typescript'],links:['hs-module'],devLinks:['other'],peerLinks:['hs-module']});
    await write('modules/hs/module.laoban.yaml',{name:'hs-module',language:'haskell',component:'example'});
    await write('modules/ts/inner/module.laoban.yaml',{name:'inner',language:'typescript',component:'example'});
    await mkdir(join(root,'modules','ts','inner','src'),{recursive:true});
    return {root,write};
}
test('Haskell knowledge: same seed, language bundle selection, authoritative fields, typed properties and full component membership', async t => {
    const {root}=await fixture(t);
    const workspace=ok(await loadLocalWorkspace(join(root,'modules','ts','inner','src')));
    const contexts=ok(moduleContexts(testPaths,all,workspace));
    assert.deepEqual(contexts.map(c=>c.module.name),['hs-module','inner','ts-module','root-module']);
    const named=name=>contexts.find(c=>c.module.name===name);
    const ts=named('ts-module'),hs=named('hs-module'),base=named('root-module');
    const v=ts.variables;
    assert.equal(v.colour,'root'); assert.equal(v.mode,null); assert.equal(v.inherited,true);
    assert.equal(v.tool,'pnpm'); assert.equal(hs.variables.tool,'stack'); assert.equal(v.demoEnabled,true);
    assert.equal(hs.variables.demoEnabled,undefined); assert.equal(v.badBootstrap,undefined);
    assert.equal(v.language,'typescript'); assert.equal(base.variables.language,undefined); assert.equal(base.variables.tool,undefined);
    assert.equal(v.moduleName,'ts-module'); assert.equal(v.module.demo,true); assert.deepEqual(v.module.links,['hs-module']);
    assert.equal(v.component.custom,'retained'); assert.equal(v.component.name,'example');
    assert.deepEqual(v.component.languages,['haskell','typescript']);
    assert.deepEqual(v.project,{name:'project',description:'Project description'}); assert.equal(v.moduleOffset,'modules/ts');
    assert.equal(v.projectOffset,'../..');assert.equal(base.variables.projectOffset,'.');
    assert.equal(v.releaseTag,undefined);assert.equal(v.version,undefined);
    assert.equal(base.variables.moduleOffset,'.'); assert.equal(base.variables.laobanDirectory,base.variables.moduleDirectory);
    const canonical=await realpath(root); assert.equal(v.laobanDirectory,normalPath(testPaths,canonical)); assert.equal(v.moduleDirectory,normalPath(testPaths,join(canonical,'modules','ts')));
    assert.equal(v.custom,'extra config'); assert.equal(v.shared,'root-override'); assert.deepEqual(v.obj,{b:false});
    for(const key of ['parents','projects','scripts','properties','name','description','inheritedBy'])assert.equal(Object.hasOwn(v,key),false,key);
    assert.equal(ts.contributions.filter(c=>c.name.endsWith('common.yaml')).length,1);
    assert.deepEqual(ok(moduleContexts(testPaths,select({module:'^ts-module$',component:'^example$',project:'^project$',folder:'^modules/ts$'}),workspace)),[ts]);
    assert.deepEqual(ok(projectModuleContexts(testPaths,select({module:'^ts-module$'}),workspace.projects[0])),[ts]);
    assert.deepEqual(ok(moduleContextsMatching(testPaths,(_,m)=>m.name==='ts-module',workspace)),[ts]);
    assert.deepEqual(ok(moduleContexts(testPaths,select({module:'not-found'}),workspace)),[]);
    assert.equal(currentModuleDirectory(testPaths,join(canonical,'modules','ts','inner','src'),workspace),normalPath(testPaths,join(canonical,'modules','ts','inner')));
    assert.equal(currentModuleDirectory(testPaths,join(canonical,'modules','ts-extra'),workspace),normalPath(testPaths,canonical));
    assert.equal(currentModuleDirectory(testPaths,dirname(canonical),workspace),undefined);
    assert.deepEqual(ok(resolveModuleScripts(testPaths,ts)).check.steps[0].action,{scope:'module',executor:'shell',command:'pnpm test'});
    assert.deepEqual(ok(resolveModuleScripts(testPaths,hs)).check.steps[0].action,{scope:'module',executor:'shell',command:'stack test'});
    failed(resolveModuleScripts(testPaths,base),/expected at least one step/);
});
test('Haskell importantVariables projects existing dictionary; program scope omits module-specific derived fields', async t => {
    const {root}=await fixture(t), workspace=ok(await loadLocalWorkspace(root));
    const [ts]=ok(moduleContexts(testPaths,select({module:'^ts-module$'}),workspace));
    const important=importantVariables(ts);
    assert.equal(important.custom,undefined); assert.equal(important.tool,'pnpm'); assert.equal(important.customProperty,false);
    assert.equal(important.module.demo,true); assert.equal(important.module.name,'ts-module'); assert.equal(important.module.description,'TS module');
    for(const key of ['language','component','template','templates','links','devLinks','peerLinks'])assert.equal(Object.hasOwn(important.module,key),false,key);
    assert.deepEqual(important.component,{name:'example',description:'Component description',languages:['haskell','typescript']});
    assert.equal(important.project,undefined); assert.equal(important.language,'typescript'); assert.equal(important.moduleName,'ts-module');
    const program=contextProgramVariables(testPaths,ts);
    assert.deepEqual(program.project,{name:'project',description:'Project description'});
    assert.equal(program.laobanDirectory,ts.variables.laobanDirectory); assert.equal(program.tool,'pnpm');assert.equal(program.demoEnabled,true);
    for(const key of ['language','module','component','moduleName','moduleDirectory','moduleOffset','projectOffset','releaseTag','version'])assert.equal(Object.hasOwn(program,key),false,key);
});
test('strict workspace acquisition vs metadata inspection; nested workspace remains independent; excluded invalid fragment fails', async t => {
    const {root,write}=await fixture(t);
    await write('child/.laoban/laoban.yaml',{name:'child',properties:{colour:'independent'}});
    await write('child/module.laoban.yaml',{name:'child',language:'typescript'});
    assert.ok(!ok(moduleContexts(testPaths,all,ok(await loadLocalWorkspace(root)))).some(c=>c.module.name==='child'));
    const child=ok(moduleContexts(testPaths,all,ok(await loadLocalWorkspace(join(root,'child')))))[0];
    assert.equal(child.variables.colour,'independent'); assert.equal(child.variables.tool,undefined);
    await write('child/.laoban/laoban.yaml',{properties:false,inheritedBy:false});
    failed(await loadLocalWorkspace(join(root,'child')),/properties/);
    await rm(join(root,'child','.laoban','laoban.yaml'));
    assert.ok((await discoverLocalProject(join(root,'child'))).warnings.some(w=>w.includes('Missing workspace configuration')));
    failed(await loadLocalWorkspace(join(root,'child')),/Missing configuration file/);
    await write('modules/duplicate/module.laoban.yaml',{name:'ts-module'});
    failed(await loadLocalWorkspace(root),/Duplicate module name/);
});
test('mocked acquisition reads root and shared parents once; guard compilation and selection separated; custom executor syntax preserved', async () => {
    const root=resolve('knowledge-memory');
    const key=p=>process.platform==='win32'?p.toLowerCase():p;
    const laoban=join(root,'.laoban'), rootFile=join(laoban,'laoban.yaml'), shared=join(laoban,'shared.yaml');
    const docs=new Map([
        [key(rootFile),{parents:['shared','shared.yaml','guarded'],projects:['child'],name:'memory',scripts:{check:{description:'Check'}}}],
        [key(shared),{properties:{base:true},scripts:{check:'http:GET /'}}],
        [key(join(laoban,'guarded.yaml')),{inheritedBy:marker('module|observe'),properties:{selected:true}}]
    ]);
    const reads=[], evaluated=[];
    const files={inspect:async p=>docs.has(key(p))?'file':[key(root),key(laoban)].includes(key(p))?'directory':undefined,
        paths:require('@laoban/filesystem-local').nativePathOperations,canonicalPath:async p=>p,pathIdentity:p=>p,readBytes:async p=>{reads.push(key(p));return new TextEncoder().encode(JSON.stringify(docs.get(key(p))))}};
    const modules={findModuleFiles:async()=>({value:['a/module.laoban.yaml','b/module.laoban.yaml'],warnings:['walker warning']}),
        readModuleDocument:async p=>({value:{name:p.includes(join('a','module.laoban.yaml'))?'a':'b'}})};
    const functions=new Map(defaultFunctions);
    let compiled=0;
    functions.set('observe',()=>{compiled++;return {value:(_dict,module)=>{evaluated.push(module.name);return {value:true,warnings:['observed '+module.name]}}}});
    const syntax=ok(executorSyntax(['http']));
    const result=await loadWorkspace(files,modules,root,testFormats,syntax,functions),workspace=ok(result);
    assert.equal(compiled,1); assert.deepEqual(evaluated,[]);
    assert.deepEqual(reads,[key(rootFile),key(shared),key(join(laoban,'guarded.yaml'))]);
    assert.equal(result.warnings.length,3);
    assert.match(result.warnings[0],/repeated reference/);assert.match(result.warnings[1],/recursive project composition/);assert.equal(result.warnings[2],'walker warning');
    assert.equal(currentModuleDirectory(testPaths,join(root,'a','src'),workspace),normalPath(testPaths,join(root,'a')));
    assert.deepEqual(evaluated,[]);
    const selected=moduleContexts(testPaths,select({module:'^b$'}),workspace);
    assert.equal(ok(selected)[0].variables.selected,true); assert.deepEqual(selected.warnings,['observed b']);
    assert.deepEqual(evaluated,['b']);
    assert.deepEqual(ok(resolveModuleScripts(testPaths,ok(selected)[0])).check.steps[0].action,{scope:'module',executor:'http',command:'GET /'});
    importantVariables(ok(selected)[0]); contextProgramVariables(testPaths,ok(selected)[0]); assert.deepEqual(evaluated,['b']);
});
test('independent guard failures and warnings accumulate only for selected modules; preparation does not run guards', async t => {
    const {root,write}=await fixture(t);
    await write('.laoban/laoban.yaml',{inheritedBy:marker('module|fail')});
    const functions=new Map(defaultFunctions);
    functions.set('fail',()=>({value:(_d,m)=>({errors:['boom '+m.name],warnings:['warning '+m.name]})}));
    const {localFileAccess}=require('@laoban/filesystem-local');
    const {localModuleSource}=require('../src/local');
    const workspace=ok(await loadWorkspace(localFileAccess,localModuleSource(localFileAccess,walkProjectFilesWith,testFormats),root,testFormats,undefined,functions));
    const result=moduleContexts(testPaths,select({module:'^(hs-module|ts-module)$'}),workspace);
    assert.equal(result.errors.length,2);failed(result,/hs.*boom hs-module/);failed(result,/ts.*boom ts-module/);
    assert.deepEqual(result.warnings,['warning hs-module','warning ts-module']);
    assert.deepEqual(moduleContexts(testPaths,select({module:'^nothing$'}),workspace),{value:[]});
});
test('all unguarded values seed every guard, properties override ordinary fields, and root guard uses module metadata',async t=>{
    const {root,write}=await fixture(t);
    await write('.laoban/laoban.yaml',{parents:['early','later'],inheritedBy:marker('module.demo'),properties:{rootSelected:true}});
    await write('.laoban/early.yaml',{inheritedBy:{value:marker('seed'),equals:false},
        ordinary:'authored',properties:{earlySelected:true,ordinary:null}});
    await write('.laoban/later.yaml',{properties:{seed:false}});
    const workspace=ok(await loadLocalWorkspace(root)),contexts=ok(moduleContexts(testPaths,all,workspace));
    const ts=contexts.find(c=>c.module.name==='ts-module'),hs=contexts.find(c=>c.module.name==='hs-module');
    for(const c of contexts){assert.equal(c.variables.earlySelected,true);assert.equal(c.variables.ordinary,null);assert.equal(c.variables.seed,false)}
    assert.equal(ts.variables.rootSelected,true);assert.equal(hs.variables.rootSelected,undefined);
});
test('empty workspace is prepared and selected without invoking guards',async t=>{
    const root=await mkdtemp(join(tmpdir(),'laoban-empty-knowledge-'));t.after(()=>rm(root,{recursive:true,force:true}));
    await mkdir(join(root,'.laoban'));await writeFile(join(root,'.laoban','laoban.yaml'),'{}');
    const workspace=ok(await loadLocalWorkspace(root));
    assert.equal(workspace.projects.length,1);assert.deepEqual(workspace.projects[0].components,[]);
    assert.deepEqual(ok(moduleContexts(testPaths,all,workspace)),[]);assert.equal(currentModuleDirectory(testPaths,root,workspace),undefined);
});

test('calculated variable definitions merge by name, respect contribution guards and preserve authoritative data',async t=>{
    const {root,write}=await fixture(t);
    await write('.laoban/common.yaml',{variables:{base:'base',overridden:'old',via:'${overridden}',moduleName:'wrong',enabled:'${language}'}});
    await write('.laoban/ts.yaml',{parents:['common'],inheritedBy:{value:'${enabled}',equals:'typescript'},variables:{overridden:'ts',local:'${moduleName}'}});
    await write('.laoban/hs.yaml',{inheritedBy:{value:'${language}',equals:'haskell'},variables:{overridden:'hs'}});
    const contexts=ok(moduleContexts(testPaths,all,ok(await loadLocalWorkspace(root))));
    const ts=contexts.find(c=>c.module.name==='ts-module'),hs=contexts.find(c=>c.module.name==='hs-module');
    const {compileValueTemplate}=require('@laoban/template');
    const render=(source,d)=>ok(ok(compileValueTemplate(source))(d));
    assert.equal(render('${base}:${via}:${local}',ts.variables),'base:ts:ts-module');
    assert.equal(render('${base}:${via}',hs.variables),'base:hs');
    assert.equal(render('${local}',hs.variables),undefined);
    assert.equal(render('${moduleName}',ts.variables),'ts-module');
    assert.equal(render('${base}:${via}',contextProgramVariables(testPaths,ts)),'base:ts');
});

test('registered template language is resolved before language guards, component grouping and scripts', async t=>{
    const {root,write}=await fixture(t);
    await write('.laoban/laoban.yaml',{name:'project',parents:['ts','hs'],scripts:{check:{description:'Check software'}},templates:{typescript:'templates/ts.yaml',base:'templates/base.yaml'}});
    await write('.laoban/templates/base.yaml',{language:'typescript',files:['base.txt']});
    await write('.laoban/templates/ts.yaml',{parent:'base',files:['ts.txt']});
    const workspace=ok(await loadLocalWorkspace(root));
    const [base]=ok(moduleContexts(testPaths,select({module:'^root-module$'}),workspace));
    assert.equal(base.variables.language,'typescript');
    assert.equal(base.variables.tool,'pnpm');
    assert.equal(base.module.authored.language,undefined);
    assert.deepEqual(base.module.effectiveTemplate.lineage,['base','typescript']);
    assert.equal(ok(resolveModuleScripts(testPaths,base)).check.steps[0].action.command,'pnpm test');
    assert.ok(workspace.projects[0].templates.effective.has('base'));
    await write('module.laoban.yaml',{name:'root-module',template:'unknown'});
    failed(await loadLocalWorkspace(root),/unknown template unknown/);
    await write('module.laoban.yaml',{name:'root-module',template:'typescript',language:'haskell'});
    failed(await loadLocalWorkspace(root),/authored language conflicts/);
    await write('module.laoban.yaml',{name:'root-module',template:'typescript',language:'typescript'});
    assert.equal(ok(await loadLocalWorkspace(root)).projects[0].modules.find(m=>m.name==='root-module').language,'typescript');
});

test('releaseTag is derived from the current version in module and workspace dictionaries',async t=>{
    const {root,write}=await fixture(t);
    for(const [version,releaseTag] of [['1.2.3-alpha.1','next'],['1.2.3-beta.2','next'],['1.2.3-rc.3','next'],['1.2.3','latest'],['1.2.3+build-with-dashes','latest']]){
        await write('.laoban/version.yaml',{version,alpha:1,beta:2,rc:3});
        const [context]=ok(moduleContexts(testPaths,select({module:'^ts-module$'}),ok(await loadLocalWorkspace(root))));
        for(const variables of [context.variables,importantVariables(context),contextProgramVariables(testPaths,context)]){
            assert.equal(variables.version,version);
            assert.equal(variables.releaseTag,releaseTag);
            for(const stage of ['alpha','beta','rc'])assert.equal(variables[stage],undefined);
        }
    }
});

test('injected Windows and POSIX path dialects drive acquisition, templates, graph, knowledge and change attribution',async()=>{
    const {buildModuleGraph,ownedModules,moduleImpact,moduleLocation}=require('../src/index');
    for(const [dialect,root] of [[nodePaths.win32,'C:\\Repo'],[nodePaths.posix,'/repo']]){
        const paths={...dialect,windowsIsAbsolute:nodePaths.win32.isAbsolute};
        const path=(...parts)=>paths.join(root,...parts);
        const documents=new Map([
            [path('.laoban','laoban.yaml'),{parents:['bundles/common','bundles/extra.JSON'],templates:{base:'templates/base.yaml'},template:'base'}],
            [path('.laoban','bundles','common.yaml'),{properties:{common:true}}],
            [path('.laoban','bundles','extra.JSON'),{properties:{extra:true}}],
            [path('.laoban','templates','base.yaml'),{language:'typescript',files:['src/config.json']}],
            [path('.laoban','version.yaml'),{version:'1.2.3',alpha:0,beta:0,rc:0}],
            [path('a','module.laoban.yaml'),{name:'a',template:'base'}],
            [path('a','nested','module.laoban.yaml'),{name:'nested',template:'base'}],
            [path('b','module.laoban.yaml'),{name:'b',template:'base',links:['a']}]
        ]);
        const start=path('a','src'),marker=path('.laoban'),reads=[];
        const dirs=new Set([root,start,marker,path('.laoban','templates')]);
        const files={paths,canonicalPath:async p=>p,pathIdentity:p=>p,inspect:async p=>documents.has(p)?'file':dirs.has(p)?'directory':undefined,
            readBytes:async p=>{assert.ok(documents.has(p),p);reads.push(p);return new TextEncoder().encode(JSON.stringify(documents.get(p)));}};
        const modules={findModuleFiles:async p=>{assert.equal(p,root);return {value:['a/module.laoban.yaml','a/nested/module.laoban.yaml','b/module.laoban.yaml']};},
            readModuleDocument:async p=>{assert.ok(documents.has(p),p);reads.push(p);return {value:documents.get(p)};}};
        const workspace=ok(await loadWorkspace(files,modules,start,testFormats));
        const project=workspace.projects[0], contexts=ok(moduleContexts(paths,all,workspace));
        const a=contexts.find(c=>c.module.name==='a'), base=project.templates.effective.get('base');
        assert.equal(project.identity.name,paths.basename(root));
        assert.equal(a.variables.laobanDirectory,root.split(paths.sep).join('/'));
        assert.equal(a.variables.moduleDirectory,path('a').split(paths.sep).join('/'));
        assert.equal(a.variables.moduleOffset,'a');assert.equal(a.variables.projectOffset,'..');
        assert.equal(a.variables.version,'1.2.3');assert.equal(a.variables.common,true);assert.equal(a.variables.extra,true);
        assert.equal(base.files[0].source,path('.laoban','templates','src','config.json'));
        assert.equal(currentModuleDirectory(paths,path('a','nested','src'),workspace),path('a','nested').split(paths.sep).join('/'));
        assert.equal(currentModuleDirectory(paths,path('a-other'),workspace),undefined);
        const owned=ownedModules(root,project.identity,project.modules);
        const graph=ok(buildModuleGraph(paths,owned));
        assert.equal(moduleLocation(paths,graph.nodes.get('b')),path('b','module.laoban.yaml'));
        assert.deepEqual(ok(moduleImpact(paths,root,owned,{kind:'paths',baseline:'working-tree',paths:['a/src/file.ts']})).affected,['a','b']);
        assert.deepEqual(ok(moduleImpact(paths,root,owned,{kind:'paths',baseline:'working-tree',paths:['a/nested/file.ts']})).affected,['nested']);
        assert.ok(reads.includes(path('.laoban','bundles','extra.JSON')));
    }
});
