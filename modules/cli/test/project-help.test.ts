import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {runCli} from '../test-support/cli-fixture';
import type {CommandServices} from '../src/commands';
import {nativeCommandServices} from '../src/commands';
import {increment} from '@laoban/observability';

const workspace=async(root:string)=>{
    const config=join(root,'.laoban'), module=join(root,'module');
    await mkdir(config,{recursive:true});
    await mkdir(module,{recursive:true});
    await writeFile(join(config,'shared.yaml'),JSON.stringify({scripts:{
        compile:{description:'Original compile',hidden:true,script:'global:echo compile'},
        internal:{description:'Internal step',hidden:true,script:'global:echo internal'},
        check:{description:'Inherited check',script:'global:echo check'}
    }}));
    await writeFile(join(config,'language.yaml'),JSON.stringify({inheritedBy:{value:'${language}',equals:'typescript'},scripts:{
        compile:{script:'global:echo extra'}, test:{description:'TypeScript tests',script:'global:echo test'}
    }}));
    await writeFile(join(config,'laoban.yaml'),JSON.stringify({name:'polish-project',parents:['shared','language'],scripts:{
        compile:{description:'Local compile',hidden:false}, zip:{description:'Custom script named zip',script:'global:echo custom'}
    }}));
    return module;
};
const forbidWorkspace: Partial<CommandServices>={
    loadWorkspace:async()=>{throw Error('Help must not acquire modules or templates');},
    loadProject:async()=>{throw Error('Help must not discover modules');},
    scriptExecutor:async()=>{throw Error('Help must not execute scripts');}
};
const sectionRows=(help:string,title:string)=>help.split(title+':\n')[1]!.split('\n\n')[0]!.split('\n')
    .filter(line=>/^  \w/.test(line)).map(line=>line.trim().split(/\s+/)[0]);
const commandRows=(help:string)=>sectionRows(help,'Commands');

test('all root help forms show inherited descriptions once, before built-in commands without planning',async t=>{
    const root=await mkdtemp(join(tmpdir(),'laoban-polish-'));
    t.after(()=>rm(root,{recursive:true,force:true}));
    const module=await workspace(root);
    const base=await runCli(root,[],forbidWorkspace);
    assert.equal(base.status,0,base.stderr);
    assert.equal(base.stderr,'');
    assert.ok(base.stdout.startsWith('Usage: laoban <command> [options]\n\nScripts:\n'));
    assert.doesNotMatch(base.stdout,/declared|availability|Internal step|--focus.*clean, config/);
    const rows=base.stdout.split('Scripts:\n')[1]!.split('\n\n')[0]!.split('\n');
    assert.deepEqual(rows.map(row=>row.trim().replace(/\s{2,}/g,'|')),['check|Inherited check','compile|Local compile','test|TypeScript tests','zip|Custom script named zip']);
    assert.deepEqual(commandRows(base.stdout),['task','patch','release','admin','version','serve','run']);
    for(const args of [['--help'],['-h'],['help'],['--metrics']]){
        const other=await runCli(module,args,forbidWorkspace);
        assert.deepEqual(other,base);
    }
    const copied:string[]=[];
    assert.deepEqual(await runCli(module,['--clip','--help'],{...forbidWorkspace,copyToClipboard:async text=>{copied.push(text);}}),base);
    assert.deepEqual(copied,[base.stdout]);
    assert.deepEqual(await runCli(module,['--clip'],{...forbidWorkspace,copyToClipboard:async text=>{copied.push(text);}}),base);
    assert.deepEqual(copied,[base.stdout,base.stdout]);
});

test('admin help exposes moved commands; old and new paths use the same global options and handlers',async t=>{
    const root=await mkdtemp(join(tmpdir(),'laoban-polish-'));
    t.after(()=>rm(root,{recursive:true,force:true}));
    const admin=await runCli(root,['admin','--help']);
    assert.equal(admin.status,0,admin.stderr);
    assert.equal(admin.stderr,'');
    assert.equal(admin.stdout.split('\n')[0],'Usage: laoban admin <command> [options]');
    const groups=[
        ['Project maintenance',['init','onboard','migration','update','clean','clean-empty','zip']],
        ['Project knowledge',['config','components','modules','module-graph','variables','scripts','templates']],
        ['Quality',['quality','architecture','debt','validate']],
        ['Execution history',['log','status','sessions','profile','metrics']],
        ['Infrastructure',['smb','worker','systems']]
    ] as const;
    assert.deepEqual(admin.stdout.trim().split('\n\n').slice(1).map(block=>block.split('\n')[0]),
        [...groups.map(([title])=>title+':'),'Options:']);
    for(const [title,names] of groups)assert.deepEqual(sectionRows(admin.stdout,title),names);
    assert.match(admin.stdout,/--focus <systems>.*Select observation systems/);
    assert.match(admin.stdout,/--clip.*Copy output to clipboard/);
    assert.doesNotMatch(admin.stdout,/Global Options:|help \[command\]/);
    for(const args of [['admin'],['admin','-h'],['help','admin']])
        assert.deepEqual(await runCli(root,args,forbidWorkspace),admin);
    const copied:string[]=[];
    assert.deepEqual(await runCli(root,['admin','--clip'],{...forbidWorkspace,copyToClipboard:async text=>{copied.push(text);}}),admin);
    assert.deepEqual(copied,[admin.stdout]);
    for(const command of ['zip','init','clean','debt','config','update','log']){
        const old=await runCli(root,[command,'--help']);
        const current=await runCli(root,['admin',command,'--help']);
        assert.equal(old.status,0,old.stderr);
        assert.equal(current.status,0,current.stderr);
        assert.equal(current.stdout.replace('Usage: laoban admin ','Usage: laoban '),old.stdout);
    }
    const dirs:string[]=[];
    const zip:CommandServices['zip']=async (ctx,directory)=>{dirs.push(directory);increment(ctx.metrics('zip'),'probe');};
    const legacy=await runCli(root,['zip','--directory','example','--metrics'],{zip});
    const moved=await runCli(root,['admin','zip','--directory','example','--metrics'],{zip});
    assert.deepEqual(moved,legacy);
    assert.equal(moved.stdout,'Metrics:\n  probe: 1\n');
    assert.deepEqual(dirs,['example','example']);
});

test('no project and invalid project leave built-in help available; nested help and invocations never discover the catalogue',async t=>{
    const root=await mkdtemp(join(tmpdir(),'laoban-polish-'));
    t.after(()=>rm(root,{recursive:true,force:true}));
    // A Windows temporary directory may sit below the user's .laoban state.
    // Reproduce that layout on every platform, independently of the host.
    await mkdir(join(root,'.laoban'));
    const child=join(root,'temp');
    await mkdir(child);
    const outside=await runCli(child,[]);
    assert.equal(outside.status,0);assert.equal(outside.stderr,'');assert.ok(outside.stdout.startsWith('Usage: laoban <command> [options]\n'));
    assert.doesNotMatch(outside.stdout,/Project:|Scripts:/);
    assert.deepEqual(await runCli(child,['--help']),outside);
    await writeFile(join(root,'.laoban','laoban.yaml'),'parents: [missing]');
    const broken=await runCli(child,['--help']);
    assert.equal(broken.status,0);assert.equal(broken.stdout,outside.stdout);
    assert.match(broken.stderr,/Cannot list project scripts: .*missing/);
    const calls:string[]=[];
    const scriptExecutor:CommandServices['scriptExecutor']=async(_ctx,_services,request)=>{calls.push('name' in request?request.name:request.command);};
    const configFiles={...nativeCommandServices(()=>{},()=>{}).configFiles,inspect:async()=>{throw Error('Unexpected config discovery');}};
    for(const args of [['probe'],['script','probe']]){
        const result=await runCli(root,args,{configFiles,scriptExecutor});
        assert.equal(result.status,0,result.stderr);
    }
    assert.deepEqual(calls,['probe','probe']);
    assert.equal((await runCli(root,['admin','--help'],{configFiles})).stderr,'');
});


test('new admin paths preserve nested inspection and read-only command outcomes',async t=>{
    const root=await mkdtemp(join(tmpdir(),'laoban-polish-'));
    t.after(()=>rm(root,{recursive:true,force:true}));
    await workspace(root);
    await writeFile(join(root,'.laoban','debt-types.yaml'),JSON.stringify({duplication:{description:'Duplicated knowledge'}}));
    for(const args of [['config','tree','--json'],['config','view','--json'],['debt','types','--json'],['init','--list'],['clean','--dry-run']]){
        const old=await runCli(root,args);
        const moved=await runCli(root,['admin',...args]);
        assert.equal(old.status,0,old.stderr);
        assert.deepEqual(moved,old,args.join(' '));
    }
});

test('hidden scripts remain inspectable and executable, including composed references',async t=>{
    const root=await mkdtemp(join(tmpdir(),'laoban-polish-hidden-'));
    t.after(()=>rm(root,{recursive:true,force:true}));
    const module=await workspace(root);
    await writeFile(join(module,'module.laoban.yaml'),JSON.stringify({name:'probe'}));
    await writeFile(join(root,'.laoban','laoban.yaml'),JSON.stringify({name:'polish-project',parents:['shared'],scripts:{
        check:{script:'script:internal'}
    }}));
    const help=await runCli(root,[]);
    assert.equal(help.status,0,help.stderr);
    assert.doesNotMatch(help.stdout,/Internal step|Original compile/);
    for(const args of [['internal','--dry-run'],['script','internal','--dry-run'],['check','--dry-run']]){
        const result=await runCli(root,args);
        assert.equal(result.status,0,result.stderr);
        assert.match(result.stdout,/echo internal/);
    }
    const inspection=await runCli(root,['admin','scripts','--json']);
    assert.equal(inspection.status,0,inspection.stderr);
    assert.match(inspection.stdout,/"internal"/);
});

test('bare command groups are successful help, including the hidden legacy group',async t=>{
    const root=await mkdtemp(join(tmpdir(),'laoban-group-help-'));
    t.after(()=>rm(root,{recursive:true,force:true}));
    for(const args of [['task'],['patch'],['admin','config'],['config'],['admin','migration'],['admin','quality'],['admin','worker']]){
        const explicit=await runCli(root,[...args,'--help'],forbidWorkspace);
        assert.equal(explicit.status,0,args.join(' '));
        assert.equal(explicit.stderr,'');
        assert.match(explicit.stdout,/^Usage: laoban /);
        assert.deepEqual(await runCli(root,args,forbidWorkspace),explicit,args.join(' '));
    }
    for(const args of [['admin','typo'],['task','typo'],['admin','quality','--unknown'],['patch','help','typo']]){
        const result=await runCli(root,args,forbidWorkspace);
        assert.notEqual(result.status,0,args.join(' '));
        assert.equal(result.stdout,'');
        assert.ok(result.stderr,args.join(' '));
    }
});
