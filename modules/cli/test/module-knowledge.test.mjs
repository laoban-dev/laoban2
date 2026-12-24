const sourcePreload=['--conditions=development',createRequire(import.meta.url).resolve('ts-node/dist/bin.js'),'--transpile-only','--project',fileURLToPath(new URL('../../../tsconfig.json',import.meta.url))];
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, mkdir, writeFile, rm, realpath, access} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,dirname,resolve} from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
const {memoryCommand,memoryCli,invokeMemoryAction}=require('@laoban/cli-transport');

const {newMemoryOutput}=require('@laoban/observability');

const {loadWorkspace}=require('@laoban/module-discovery');

const {valueOrThrow:ok}=require('@laoban/errors');

const cli=fileURLToPath(new URL('../src/index.ts',import.meta.url));
const run=(cwd,...args)=>spawnSync(process.execPath,[...sourcePreload,cli,'admin',...args],{cwd,encoding:'utf8'});
const json=result=>{assert.equal(result.status,0,result.stderr);return JSON.parse(result.stdout)};
const marker=s=>'$'+'{'+s+'}';
const slash=path=>path.replace(/\\/g,'/');
async function fixture(t){
    const root=await mkdtemp(join(tmpdir(),'laoban-admin-knowledge-'));t.after(()=>rm(root,{recursive:true,force:true}));
    const write=async(name,value)=>{const p=join(root,name);await mkdir(dirname(p),{recursive:true});await writeFile(p,JSON.stringify(value))};
    await write('.laoban/laoban.yaml',{name:'example-project',description:'Example',parents:['ts','hs'],custom:'full only',scripts:{check:{description:'Check'}}});
    await write('.laoban/components.yaml',{example:{description:'Example component',custom:'full only'}});
    await write('.laoban/ts.yaml',{inheritedBy:{value:marker('language'),equals:'typescript'},properties:{tool:'pnpm'},scripts:{check:'pnpm test',unsafe:{description:'Not executed',script:'file:touch(should-not-exist)'}}});
    await write('.laoban/hs.yaml',{inheritedBy:{value:marker('language'),equals:'haskell'},properties:{tool:'stack'},scripts:{check:'stack test'}});
    await write('a/module.laoban.yaml',{name:'a',language:'typescript',component:'example',demo:true,links:['b']});
    await write('b/module.laoban.yaml',{name:'b',language:'haskell',component:'example'});
    const deep=join(root,'a','src'); await mkdir(deep,{recursive:true});
    return {root,deep,write};
}

test('Haskell admin variables: real dictionary, important/full projection, selectors and stable machine-readable JSON',async t=>{
    const {root,deep}=await fixture(t),canonical=slash(await realpath(root));
    const result=run(deep,'variables','-m','^a$','-c','^example$','--project','^example-project$','--folder','^a$','--json');
    assert.equal(result.stderr,'');
    assert.deepEqual(json(result),{root:canonical,modules:[{name:'a',directory:'a',variables:{
        tool:'pnpm',language:'typescript',module:{name:'a',demo:true},
        component:{name:'example',description:'Example component',languages:['haskell','typescript']},
        moduleName:'a',laobanDirectory:canonical,moduleDirectory:canonical+'/a',moduleOffset:'a'
    }}]});
    const full=json(run(deep,'variables','--full','--json','--directory',root));
    assert.deepEqual(full.modules.map(m=>m.name),['a','b']);
    const a=full.modules[0].variables;
    assert.equal(a.custom,'full only');assert.equal(a.component.custom,'full only');assert.deepEqual(a.module.links,['b']);
    assert.deepEqual(a.project,{name:'example-project',description:'Example'});
    assert.equal(full.modules[1].variables.tool,'stack');
    assert.deepEqual(json(run(deep,'variables','--module','^none$','--json')),{root:canonical,modules:[]});
    const text=run(deep,'variables','-m','^a$');assert.equal(text.status,0,text.stderr);
    assert.match(text.stdout,/^a  a\n/);assert.match(text.stdout,/  tool: pnpm/);
});
test('effective script inspection is per module, uses resolved actions and never executes scripts',async t=>{
    const {root,deep,write}=await fixture(t);
    const document=json(run(deep,'scripts','--json'));
    assert.deepEqual(document.modules.map(m=>m.name),['a','b']);
    assert.equal(document.modules[0].scripts.check.steps[0].action.command,'pnpm test');
    assert.equal(document.modules[1].scripts.check.steps[0].action.command,'stack test');
    assert.equal(document.modules[0].scripts.unsafe.steps[0].action.executor,'file');
    assert.equal(document.modules[1].scripts.unsafe,undefined);
    await assert.rejects(access(join(root,'a','should-not-exist')));
    await write('c/module.laoban.yaml',{name:'c'});
    assert.equal(run(deep,'variables','--json').status,0);
    const incomplete=run(deep,'scripts','--json');assert.notEqual(incomplete.status,0);assert.equal(incomplete.stdout,'');
    assert.match(incomplete.stderr,/expected at least one step/);
    assert.equal(json(run(deep,'scripts','-m','^a$','--json')).modules.length,1);
});
test('strict canonical validation precedes selector, warnings remain stderr, focused observations',async t=>{
    const {root,deep,write}=await fixture(t);
    const focused=run(deep,'variables','--metrics','--profile','--debug','--focus','variables','-m','^a$');
    assert.equal(focused.status,0,focused.stderr);assert.match(focused.stdout,/\[variables\]/);
    assert.match(focused.stdout,/variables.construct: 1/);assert.doesNotMatch(focused.stdout,/\[files\]|variables.load/);
    const scripts=run(deep,'scripts','--metrics','--focus','scripts');
    assert.equal(scripts.status,0,scripts.stderr);assert.match(scripts.stdout,/scripts.resolve: 1/);assert.doesNotMatch(scripts.stdout,/variables.construct/);
    const invalid=run(deep,'variables','--module','[','--json');assert.notEqual(invalid.status,0);assert.equal(invalid.stdout,'');
    assert.match(invalid.stderr,/invalid regex/);
    await write('.laoban/laoban.yaml',{parents:['ts','ts.yaml','hs'],projects:['child'],scripts:{check:{description:'Check'}}});
    const repeated=run(deep,'variables','--json');assert.equal(repeated.status,0,repeated.stderr);JSON.parse(repeated.stdout);
    assert.match(repeated.stderr,/Warning: .*repeated reference/);assert.match(repeated.stderr,/recursive project composition/);
    await write('.laoban/hs.yaml',{inheritedBy:false,properties:false});
    const broken=run(deep,'variables','-m','^a$','--json');assert.notEqual(broken.status,0);assert.equal(broken.stdout,'');
    assert.match(broken.stderr,/properties/);
    await rm(join(root,'.laoban','laoban.yaml'));
    const missing=run(deep,'variables','--json');assert.notEqual(missing.status,0);assert.equal(missing.stdout,'');
    assert.match(missing.stderr,/Missing configuration file/);
    assert.equal(run(deep,'modules','--json').status,0);
});
test('declarative variables and scripts command uses memory CLI and injected prepared workspace',async()=>{
    const directory=resolve('knowledge-cli-memory'), config=join(directory,'.laoban','laoban.yaml'), calls=[];
    const files={inspect:async p=>p===config?'file':[directory,join(directory,'.laoban')].includes(p)?'directory':undefined,
        canonicalPath:async p=>p,readBytes:async()=>new TextEncoder().encode(JSON.stringify({scripts:{x:{description:'X',script:'echo x'}}}))};
    const modules={findModuleFiles:async()=>({value:['a/module.laoban.yaml']}),readModuleDocument:async()=>({value:{name:'a'}})};
    const workspace=ok(await loadWorkspace(files,modules,directory)), root=memoryCommand('laoban'), output=newMemoryOutput(), error=newMemoryOutput();
    const {registerCommands}=require('../src/commands');
    registerCommands(memoryCli,root,{cwd:()=>directory,output:output.write,error:error.write,loadProject:async()=>{throw Error('not metadata')},
        configFiles:files,zip:async()=>{throw Error('not zip')},loadWorkspace:async dir=>{calls.push(dir);return {value:workspace}}});
    const admin=root.children.find(c=>c.name==='admin');
    const variables=admin.children.find(c=>c.name==='variables'),scripts=admin.children.find(c=>c.name==='scripts');
    assert.ok(variables.options.some(o=>o.flags==='--full'));assert.ok(!scripts.options.some(o=>o.flags==='--full'));assert.deepEqual(calls,[]);
    await invokeMemoryAction(variables,[],{json:true,full:true});
    await invokeMemoryAction(scripts,[],{json:true,directory:'explicit'});
    const documents=output.read().trim().split('\n').map(JSON.parse);
    assert.equal(documents[0].modules[0].variables.moduleName,'a');assert.equal(documents[1].modules[0].scripts.x.steps[0].action.command,'echo x');
    assert.deepEqual(calls,[directory,'explicit']);assert.equal(error.read(),'');
});

test('admin templates reports canonical and inherited definitions without writing source or target files',async t=>{
    const {root,deep,write}=await fixture(t);
    await write('.laoban/laoban.yaml',{name:'example-project',templates:{child:'templates/child.yaml',base:'templates/base.yaml'}});
    await write('.laoban/templates/base.yaml',{language:'typescript',files:['a.txt']});
    await write('.laoban/templates/child.yaml',{parent:'base',files:['b.txt']});
    await write('a/module.laoban.yaml',{name:'a',template:'child'});
    const view=json(run(deep,'templates','--json'));
    assert.deepEqual(view.projects[0].templates.map(t=>t.name),['base','child']);
    assert.deepEqual(view.projects[0].templates[1].effective.lineage,['base','child']);
    assert.equal(view.projects[0].templates[1].effective.language,'typescript');
    assert.deepEqual(view.projects[0].templates[1].effective.files.map(f=>f.target),['a.txt','b.txt']);
    await assert.rejects(access(join(root,'a','a.txt')));
    await write('.laoban/templates/base.yaml',{parent:'child'});
    const failed=run(deep,'templates','--json');assert.notEqual(failed.status,0);assert.equal(failed.stdout,'');
    assert.match(failed.stderr,/cycle/i);
});
