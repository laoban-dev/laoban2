const sourcePreload=['--conditions=development',createRequire(import.meta.url).resolve('ts-node/dist/bin.js'),'--transpile-only','--project',fileURLToPath(new URL('../../../tsconfig.json',import.meta.url))];
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtemp,mkdir,writeFile,rm,realpath} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
const {memoryCli,memoryCommand,invokeMemoryAction}=require('@laoban/cli-transport');

const {newMemoryOutput}=require('@laoban/observability');

const {registerCommands}=require('../src/commands');

const {parseModule}=require('@laoban/module-discovery');

const {valueOrThrow}=require('@laoban/errors');


const cli=fileURLToPath(new URL('../src/index.ts',import.meta.url));
const run=(cwd,...args)=>spawnSync(process.execPath,[...sourcePreload,cli,...args],{cwd,encoding:'utf8'});
const json=result=>{assert.equal(result.status,0,result.stderr);return JSON.parse(result.stdout)};
async function fixture(t){
    const root=await mkdtemp(join(tmpdir(),'laoban-cli-listing-'));t.after(()=>rm(root,{recursive:true,force:true}));
    const project=join(root,'project with spaces');
    const write=async(relative,text)=>{const f=join(project,relative);await mkdir(dirname(f),{recursive:true});await writeFile(f,text)};
    await write('.laoban/laoban.yaml','name: main-project\ndescription: Root example');
    await write('.laoban/components.yaml','example: {description: Root component}\nunused: {}');
    await write('modules/hello/module.laoban.yaml','name: hello\nlanguage: typescript\ncomponent: example\ndescription: Hello module');
    await write('demos/nested/.laoban/laoban.yaml','name: nested');
    await write('demos/nested/module.laoban.yaml','name: nested-module\ncomponent: nested-component\nlanguage: java');
    const deep=join(project,'modules','hello','src');await mkdir(deep);
    return {root,project,deep,write};
}
test('Haskell listing contract: nearest root, ordered table and exact JSON shape, components omit member rows',async t=>{
    const {root,project,deep}=await fixture(t);
    const result=run(deep,'admin','modules');assert.equal(result.status,0,result.stderr);
    for(const word of ['Workspace:','Root example','Hello module','typescript','example','modules/hello','Root component'])assert.ok(result.stdout.includes(word),word);
    assert.doesNotMatch(result.stdout,/nested-module|unused/);
    const rows=result.stdout.trimEnd().split('\n').slice(2);
    assert.deepEqual(rows.map(row=>row.trim().split(/\s+/)[0]),['main-project','example','hello']);
    assert.match(rows[2],/^    hello/);
    const decoded=json(run(deep,'admin','modules','--json'));
    assert.deepEqual(decoded,{root:(await realpath(project)).replace(/\\/g,'/'),project:{name:'main-project',description:'Root example',directory:'.',shared:false,
        components:[{name:'example',description:'Root component',languages:['typescript'],moduleCount:1,modules:[
            {name:'hello',language:'typescript',component:'example',description:'Hello module',directory:'modules/hello',file:'modules/hello/module.laoban.yaml'}
        ]}],projects:[]}});
    assert.deepEqual(json(run(root,'admin','modules','--directory','project with spaces','--json')),decoded);
    const components=run(deep,'admin','components');assert.equal(components.status,0);assert.match(components.stdout,/MODULES/);assert.doesNotMatch(components.stdout,/Hello module/);
    const componentJson=json(run(deep,'admin','components','--component','^example$','--module','^hello$','--json'));
    assert.deepEqual(componentJson.project.components,[{name:'example',description:'Root component',languages:['typescript'],moduleCount:1}]);
    const child=json(run(root,'admin','modules','--directory',join(project,'demos','nested'),'--json'));
    assert.equal(child.project.name,'nested');assert.equal(child.project.components[0].modules[0].directory,'.');
});

test('module selectors, component language summaries and empty selections',async t=>{
    const {deep,write}=await fixture(t);
    await write('modules/java-module/module.laoban.yaml','name: java-module\ncomponent: example\nlanguage: java');
    await write('modules/second-ts/module.laoban.yaml','name: second-ts\ncomponent: example\nlanguage: typescript');
    await write('modules/unassigned/module.laoban.yaml','name: unassigned');
    const mixed=json(run(deep,'admin','components','-c','^example$','--json'));
    assert.deepEqual(mixed.project.components,[{name:'example',description:'Root component',languages:['java','typescript'],moduleCount:3}]);
    const selected=json(run(deep,'admin','modules','-c','^example$','-m','^hello$','--project','^main-project$','--folder','^modules/hello$','--json'));
    assert.deepEqual(selected.project.components[0].languages,['typescript']);assert.equal(selected.project.components[0].moduleCount,1);
    for(const args of [['-m','^HELLO$'],['-m','^hello$','-c','other'],['--project','^other$'],['--folder','^hello$']]){
        const empty=json(run(deep,'admin','modules','--json',...args));assert.equal(empty.project.name,'main-project');assert.deepEqual(empty.project.components,[]);
    }
    const all=json(run(deep,'admin','modules','--json'));
    assert.equal(all.project.components.at(-1).name,null);assert.equal(all.project.components.at(-1).modules[0].language,null);
});

test('invalid selectors/directories/declarations and duplicates cannot emit partial JSON or be hidden by selection',async t=>{
    const {deep,write,project}=await fixture(t);
    for(const args of [['--module','['],['--component','['],['--project','['],['--folder','['],['--directory','missing'],['--directory',''],['--directory',join(project,'.laoban','laoban.yaml')],['--module']]){
        const result=run(deep,'admin','modules','--json',...args);assert.notEqual(result.status,0,args.join(' '));assert.ok(result.stderr);
        assert.doesNotMatch(result.stdout,/"project":/);
    }
    await write('modules/invalid/module.laoban.yaml','false');
    let result=run(deep,'admin','modules','-m','^hello$','--json');assert.notEqual(result.status,0);assert.match(result.stderr,/Error: .*modules\/invalid\/module.laoban.yaml/);assert.equal(result.stdout,'');
    await write('modules/invalid/module.laoban.yaml','name: hello');
    result=run(deep,'admin','components','-m','^other$','--json');assert.notEqual(result.status,0);assert.match(result.stderr,/Duplicate module name/);assert.equal(result.stdout,'');
});

test('incomplete marker warning goes to stderr, JSON stays machine readable, no fallback to ancestor',async t=>{
    const {project}=await fixture(t);
    const child=join(project,'incomplete');await mkdir(join(child,'.laoban'),{recursive:true});
    const result=run(child,'admin','modules','--json');
    assert.match(result.stderr,/Warning: Missing workspace configuration/);
    assert.deepEqual(json(result).project,{name:'incomplete',description:null,directory:'.',shared:false,components:[],projects:[]});
});

test('module discovery observations are independently selectable, and load failures still counted',async t=>{
    const {deep}=await fixture(t);
    const modules=run(deep,'--focus','modules','admin','modules','--metrics','--profile','--debug');
    assert.equal(modules.status,0,modules.stderr);assert.match(modules.stdout,/modules.select: 1/);assert.match(modules.stdout,/\[modules\]/);assert.doesNotMatch(modules.stdout,/\[files\]|modules.load/);
    const failed=run(deep,'admin','modules','--directory','missing','--metrics','--focus','files');
    assert.notEqual(failed.status,0);assert.match(failed.stdout,/modules.load: 1/);assert.match(failed.stdout,/modules.load.failure: 1/);assert.doesNotMatch(failed.stdout,/Workspace:/);
});

test('same declaration and actual handler tested using the memory CLI and injected project source',async()=>{
    const root=memoryCommand('laoban'),output=newMemoryOutput(),error=newMemoryOutput(),calls=[];
    const project={definition:{identity:{name:'demo',description:null,directory:'root'},references:[]},componentDefinitions:new Map(),
        modules:[valueOrThrow(parseModule('a/module.laoban.yaml',{name:'a',component:'example'}))]};
    registerCommands(memoryCli,root,{cwd:()=>'/cwd',output:output.write,error:error.write,loadWorkspace:async()=>{throw Error('not knowledge')},configFiles:{},zip:async()=>{throw Error('not zip')},
        loadProject:async directory=>{calls.push(directory);return {value:project,warnings:['sample warning']}}});
    const admin=root.children.find(c=>c.name==='admin'),modules=admin.children.find(c=>c.name==='modules');
    assert.equal(modules.rejectExcess,true);assert.ok(modules.options.some(o=>o.flags==='-m, --module <pattern>'));
    assert.deepEqual(calls,[]);await invokeMemoryAction(modules,[],{json:true,directory:'explicit',module:'^a$'});
    assert.deepEqual(calls,['explicit']);assert.equal(JSON.parse(output.read()).project.components[0].moduleCount,1);
    assert.equal(error.read(),'Warning: sample warning\n');
});
