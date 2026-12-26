import {test} from 'node:test';
import type {TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {join} from 'node:path';
import {mkdir,writeFile,readFile,stat} from 'node:fs/promises';
import {valueOrThrow as ok} from '@laoban/errors';
import type {ScriptCommandServices} from '@laoban/command-script';
import type {ObservationSource,ObservationStore} from '@laoban/session';

// The shared workflow fixtures remain JavaScript. Type their boundary until
// the wider fixture migration, rather than introducing another JS source file.
interface Fixture {
    root:string;
    config:string;
    store:ObservationStore&ObservationSource;
    add:(module:string,script:string,succeeded:boolean)=>Promise<void>;
}
interface CliResult {code:number;stdout:string;stderr:string}
const {fixture}=require('../test-support/failing-fixture.mjs') as {fixture:(t:TestContext)=>Promise<Fixture>};
const {runCli}=require('../test-support/cli-fixture.mjs') as {
    runCli:(root:string,args:readonly string[],overrides?:Partial<ScriptCommandServices>)=>Promise<CliResult>
};
const {nativeCommandServices}=require('../test-support/commands.cjs') as {
    nativeCommandServices:(output:ScriptCommandServices['output'],error:ScriptCommandServices['error'])=>Pick<ScriptCommandServices,'executors'>
};

// Only the fields of the public JSON plan used by these assertions.
interface WorkspaceAction {
    command:string;
    validationMembers:string[];
    reports:{module:string|null}[];
}
interface PlanNode {target:{scope:string}; action:WorkspaceAction}
interface DryPlan {nodes:PlanNode[]}
const parsePlan=(stdout:string):DryPlan=>JSON.parse(stdout) as DryPlan;

const writeDescriptor=async(root:string,name:string,settings:Record<string,boolean>={})=>{
    const directory=join(root,'modules',name);
    await mkdir(directory,{recursive:true});
    await writeFile(join(directory,'module.laoban.yaml'),JSON.stringify({name,language:'typescript',...settings}));
};
const filtered=(command:string)=>[...command.matchAll(/--filter "([^"]+)"/g)].map(m=>m[1]!);
const producer=(plan:DryPlan)=>plan.nodes.filter(n=>n.target.scope==='workspace'&&n.action.command!=='pnpm install');
const checkSelection=(command:string,universe:readonly string[],selected:readonly string[])=>{
    const filters=filtered(command),negative=filters.filter(f=>f.startsWith('!'));
    if(negative.length){
        assert.equal(negative.length,filters.length);
        assert.deepEqual(universe.filter(d=>!negative.includes('!./'+d)).sort(),selected.map(n=>'modules/'+n).sort());
    }else assert.deepEqual(filters.sort(),selected.map(n=>'./modules/'+n).sort());
};
test('270 modules: three opt-outs use a single short command and exact reports for both workflows',async t=>{
    const {root}=await fixture(t);
    const originals=['a','b','c','d','e','f'];
    const names=[...originals,...Array.from({length:264},(_,i)=>'module-with-a-long-path-'+String(i).padStart(3,'0'))];
    const compileOff=['a','b','c'],testOff=['d','e','f'];
    for(const name of names)await writeDescriptor(root,name,{compile:!compileOff.includes(name),test:!testOff.includes(name)});
    const universe=['.',...names.map(n=>'modules/'+n)];
    const native=nativeCommandServices(()=>{},()=>{}).executors;
    const executors:ScriptCommandServices['executors']={...native,commandCapacity:(_,r)=>({value:r.command.length<=7000})};
    const readPlan=async(script:string,...args:string[])=>{
        const r=await runCli(root,[script,...args,'--dry-run','--json'],{executors,workspaceSelectionDirectories:async()=>universe,
            changes:async()=>({kind:'all',reason:'fixture'})});assert.equal(r.code,0,r.stderr);return parsePlan(r.stdout);
    };
    for(const [script,off] of [['compile',compileOff],['test',testOff]] as const){
        const selected=names.filter(n=>!off.includes(n)).sort(),plan=await readPlan(script,'--build');
        const commands=producer(plan);
        assert.equal(commands.length,1);
        const action=commands[0]!.action;
        assert.ok(action.command.length<300);
        assert.deepEqual(action.validationMembers,selected);
        assert.deepEqual(action.reports.map(r=>r.module),selected);
        assert.equal(filtered(action.command).length,4); // three guards, plus explicit root exclusion
        checkSelection(action.command,universe,selected);
        const one=producer(await readPlan(script,'--build','--module','^module-with-a-long-path-000$'));
        assert.deepEqual(filtered(one[0]!.action.command),['./modules/module-with-a-long-path-000']);
    }
    // All excluded work is a skip, never an unfiltered native invocation.
    assert.equal(producer(await readPlan('compile','--build','--module','^[abc]$')).length,0);
});
test('real pnpm exclusion commands respect guards, unmanaged packages and the root; metrics match exact work', {timeout:90000},async t=>{
    const {root,config,store}=await fixture(t);
    const names=['a','b','c','d','e','f','g','h','i','j','k','l'];
    const compileOff=['f'],testOff=['e'];
    for(const name of names){
        await writeDescriptor(root,name,{compile:!compileOff.includes(name),test:!testOff.includes(name)});
        const directory=join(root,'modules',name);
        await writeFile(join(directory,'package.json'),JSON.stringify({name,version:'1.0.0',private:true,scripts:{build:'node compile.cjs',test:'node test.cjs'}}));
        await writeFile(join(directory,'compile.cjs'),"require('node:fs').writeFileSync('tsc-results.txt','Files: 2\\nTotal time: 0.1s\\n',{flag:'wx'})");
        await writeFile(join(directory,'test.cjs'),"require('node:fs').writeFileSync('test-results.json',JSON.stringify({success:true,duration_ms:10,counts:{tests:2,passed:2,failed:0,skipped:0,todo:0,cancelled:0,suites:0}}),{flag:'wx'})");
    }
    // Any accidental root or unmanaged invocation fails loudly.
    const forbidden={private:true,version:'1.0.0',scripts:{build:'node -e "process.exit(91)"',test:'node -e "process.exit(92)"'}};
    await writeFile(join(root,'package.json'),JSON.stringify({name:'fixture',...forbidden}));
    await mkdir(join(root,'modules','unmanaged'));
    await writeFile(join(root,'modules','unmanaged','package.json'),JSON.stringify({name:'unmanaged',...forbidden}));
    await writeFile(join(root,'pnpm-workspace.yaml'),'packages:\n  - modules/*\nincludeWorkspaceRoot: true\n');
    const universe=['.',...names.map(n=>'modules/'+n),'modules/unmanaged'];
    for(const [script,off,report] of [['compile',compileOff,'tsc-results.txt'],['test',testOff,'test-results.json']] as const){
        const selected=names.filter(n=>!off.includes(n)).sort();
        const run=(...args:string[])=>runCli(root,args,{changes:async()=>({kind:'all',reason:'fixture'})});
        const dry=await run(script,'--build','--dry-run','--json');assert.equal(dry.code,0,dry.stderr);
        const commands=producer(parsePlan(dry.stdout));assert.equal(commands.length,1);
        checkSelection(commands[0]!.action.command,universe,selected);
        assert.equal(filtered(commands[0]!.action.command).length,3);
        const r=await run(script,'--build');assert.equal(r.code,0,r.stderr+'\n'+r.stdout);
        for(const name of selected)assert.ok((await stat(join(config,'results','modules',name,report))).isFile());
        for(const name of [...off,'unmanaged'])await assert.rejects(stat(join(config,'results','modules',name,report)),{code:'ENOENT'});
        const status=ok(await store.readStatus()).filter(s=>s.script===script&&s.attribution?.module!=null);
        assert.deepEqual(status.map(s=>s.attribution?.module).sort(),selected);
        assert.ok(status.every(s=>s.succeeded&&s.metrics?.[script==='compile'?'files':'tests']===2));
    }
    // Even a full Laoban selection must exclude known unmanaged packages.
    for(const name of names)await writeDescriptor(root,name);
    const full=await runCli(root,['compile','--build','--dry-run','--json'],{changes:async()=>({kind:'all',reason:'fixture'})});
    assert.equal(full.code,0,full.stderr);
    const commands=producer(parsePlan(full.stdout));assert.equal(commands.length,1);
    checkSelection(commands[0]!.action.command,universe,names);
});

test('unknown or incomplete inventory and unsafe complement paths fall back to inclusion',async t=>{
    const {root}=await fixture(t);
    const selected=['a','b','c','d','e'];
    await writeDescriptor(root,'f',{compile:false,test:false});
    const universe=['.',...selected.map(n=>'modules/'+n),'modules/f'];
    for(const alternative of [undefined,universe.filter(d=>d!=='modules/a'),[...universe,'modules/unsafe&name'],[...universe,'modules/unsafe\n']]){
        for(const script of ['compile','test']){
            const r=await runCli(root,[script,'--build','--dry-run','--json'],{workspaceSelectionDirectories:async()=>alternative,
                changes:async()=>({kind:'all',reason:'fixture'})});
            assert.equal(r.code,0,r.stderr);
            const commands=producer(parsePlan(r.stdout));assert.equal(commands.length,1);
            assert.deepEqual(filtered(commands[0]!.action.command),selected.map(n=>'./modules/'+n));
        }
    }
});
test('make and failed retry use exact complement; profile splits recalculate it per command',async t=>{
    const {root,config,store,add}=await fixture(t);
    const names=['a','b','c','d','e','f'],selected=names.slice(0,5);
    const configFile=join(config,'laoban.yaml'),authored=JSON.parse(await readFile(configFile,'utf8'));
    await writeFile(configFile,JSON.stringify({...authored,properties:{...authored.properties,makeBuildThresholdPercent:100}}));
    const universe=['.',...names.map(n=>'modules/'+n)];
    for(const script of ['compile','test'])for(const name of selected)await add(name,script,false);
    const readPlan=async(script:string,mode:string)=>{
        const r=await runCli(root,[script,mode,'--dry-run','--json'],{workspaceSelectionDirectories:async()=>universe,
            changes:async()=>{assert.notEqual(mode,'--failing');return {kind:'paths',baseline:'working-tree',paths:selected.map(n=>'modules/'+n+'/changed.ts')};}});
        assert.equal(r.code,0,r.stderr);return parsePlan(r.stdout);
    };
    for(const script of ['compile','test'])for(const mode of ['--make','--failing']){
        const p=producer(await readPlan(script,mode));assert.equal(p.length,1);
        checkSelection(p[0]!.action.command,universe,selected);
        assert.ok(filtered(p[0]!.action.command).every(f=>f.startsWith('!')));
        assert.deepEqual(p[0]!.action.validationMembers,selected);
    }
    for(const name of names)await store.appendProfile({schemaVersion:1,session:'2000-01-01-001-check',instance:name,invocation:'check',script:'test',step:2,
        directory:'modules/'+name,finishedAt:'2000-01-01T00:00:00.000Z',durationNs:(name==='e'?9000:100)*1e6,attribution:{project:'fixture',module:name,component:null}},'modules/'+name);
    const groups=producer(await readPlan('test','--make'));
    assert.ok(groups.length>1);
    for(const n of groups){
        checkSelection(n.action.command,universe,n.action.validationMembers);
        assert.deepEqual(n.action.reports.map(r=>r.module),n.action.validationMembers);
    }
    assert.deepEqual(groups.flatMap(n=>n.action.validationMembers).sort(),selected);
});

test('capacity can split when both exact representations are too long; every partition recomputes its complement',async t=>{
    const {root}=await fixture(t);
    const names=['a','b','c','d','e','f','g','h','i','j','k','l'],selected=names.slice(0,8);
    for(const name of names)await writeDescriptor(root,name,{compile:selected.includes(name),test:selected.includes(name)});
    const universe=['.',...names.map(n=>'modules/'+n)];
    const native=nativeCommandServices(()=>{},()=>{}).executors;
    let budget=10000;
    const executors:ScriptCommandServices['executors']={...native,commandCapacity:(_,r)=>({value:r.command.length<=budget})};
    const plan=async (script:string)=>{
        const r=await runCli(root,[script,'--build','--dry-run','--json'],{executors,workspaceSelectionDirectories:async()=>universe,
            changes:async()=>({kind:'all',reason:'fixture'})});
        assert.equal(r.code,0,r.stderr);return producer(parsePlan(r.stdout));
    };
    for(const script of ['compile','test']){
        budget=10000;
        const original=await plan(script);assert.equal(original.length,1);
        assert.ok(filtered(original[0]!.action.command).every(f=>f.startsWith('!')));
        budget=original[0]!.action.command.length-42;
        const groups=await plan(script);assert.ok(groups.length>1);
        for(const node of groups){
            assert.ok(node.action.command.length<=budget);
            checkSelection(node.action.command,universe,node.action.validationMembers);
            assert.deepEqual(node.action.reports.map(r=>r.module),node.action.validationMembers);
        }
        assert.deepEqual(groups.flatMap(n=>n.action.validationMembers).sort(),selected);
    }
});


test('single-module validation uses an explicit inclusion even when the native complement is shorter',async t=>{
    const {root,add}=await fixture(t);
    const reads:string[]=[];
    const workspaceSelectionDirectories=async()=>{reads.push('probe');return ['.','modules/b'];};
    const run=(...args:string[])=>runCli(root,[...args,'--dry-run','--json'],{workspaceSelectionDirectories,
        changes:async()=>({kind:'all',reason:'fixture'})});
    for(const script of ['compile','test']){
        const direct=await run(script,'--build','--module','^b$');
        assert.equal(direct.code,0,direct.stderr);
        assert.deepEqual(filtered(producer(parsePlan(direct.stdout))[0]!.action.command),['./modules/b']);
        assert.deepEqual(reads,[],'direct single-module invocation requires no native probe');
    }
    await add('b','test',false);
    const retry=await run('test','--failing');
    assert.equal(retry.code,0,retry.stderr);
    assert.deepEqual(filtered(producer(parsePlan(retry.stdout))[0]!.action.command),['./modules/b']);
    assert.deepEqual(reads,['probe']);
});
