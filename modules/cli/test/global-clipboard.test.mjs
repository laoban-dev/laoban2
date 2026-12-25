import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createRequire} from 'node:module';
import {runCli} from '../test-support/cli-fixture.mjs';
const require=createRequire(import.meta.url);
const {increment}=require('@laoban/observability');
const {runLaoban}=require('../src/launcher');
const {nativeCommandServices}=require('../src/commands');

test('global --clip works before or after nested commands, only once, and also copies help',async()=>{
    const copied=[],copyToClipboard=async text=>{copied.push(text);};
    const plain=await runCli(tmpdir(),['admin','systems'],{copyToClipboard});
    assert.equal(plain.status,0,plain.stderr);
    assert.deepEqual(copied,[]);
    for(const args of [['--clip','admin','systems'],['admin','--clip','systems'],['admin','systems','--clip'],['--clip','admin','systems','--clip']]){
        const result=await runCli(tmpdir(),args,{copyToClipboard});
        assert.equal(result.status,0,result.stderr);assert.equal(result.stdout,plain.stdout);
        assert.equal(copied.at(-1),plain.stdout);
    }
    assert.equal(copied.length,4);
    for(const args of [['--help'],['admin','metrics','--help']]){
        const help=await runCli(tmpdir(),args,{copyToClipboard});
        const result=await runCli(tmpdir(),['--clip',...args],{copyToClipboard});
        assert.equal(result.status,0,result.stderr);assert.equal(result.stdout,help.stdout);
        assert.match(result.stdout,/--clip/);assert.equal(copied.at(-1),help.stdout);
        assert.equal((result.stdout.match(/--clip/g)??[]).length,1);
    }
    assert.equal(copied.length,6);
});

test('zip without a command-specific flag streams output, includes profiling/metrics and preserves primary failure',async()=>{
    const copied=[],copyToClipboard=async text=>{copied.push(text);};
    const zip=async context=>{context.output('First 日本語\n');increment(context.metrics('zip'),'demo');context.output('Last 🧪\n');};
    const args=['zip','--metrics'];
    const plain=await runCli(tmpdir(),args,{zip,copyToClipboard});
    assert.equal(plain.status,0,plain.stderr);assert.match(plain.stdout,/Metrics:\n  demo: 1/);assert.deepEqual(copied,[]);
    const clipped=await runCli(tmpdir(),[...args,'--clip'],{zip,copyToClipboard});
    assert.equal(clipped.status,0,clipped.stderr);assert.equal(clipped.stdout,plain.stdout);assert.deepEqual(copied,[plain.stdout]);
    const broken=async context=>{context.output('partial useful stdout\n');throw Error('primary failure');};
    const failed=await runCli(tmpdir(),['zip','--clip'],{zip:broken,copyToClipboard});
    assert.equal(failed.status,1);assert.match(failed.stderr,/primary failure/);assert.equal(copied.at(-1),failed.stdout);
    const copyFailure=await runCli(tmpdir(),['zip','--clip'],{zip:broken,copyToClipboard:async()=>{throw Error('clipboard busy');}});
    assert.equal(copyFailure.status,1);assert.equal(copyFailure.stdout,failed.stdout);
    assert.match(copyFailure.stderr,/primary failure/);assert.match(copyFailure.stderr,/Copy stdout to clipboard.*clipboard busy/);
    const unavailable=await runCli(tmpdir(),['zip','--clip'],{zip,copyToClipboard:undefined});
    assert.notEqual(unavailable.status,0);assert.match(unavailable.stderr,/Clipboard output is unavailable/);
    const before=copied.length;
    for(const [command,overrides] of [
        [['zip','--clip'],{zip:async()=>{}}],
        [['zip','--clip'],{zip:async()=>{throw Error('no stdout');}}],
        [['zip','--unknown','--clip'],{zip}],
    ]){
        const result=await runCli(tmpdir(),command,{copyToClipboard,...overrides});
        assert.equal(result.stdout,'');assert.equal(copied.length,before);
    }
});

test('one tee preserves order, split UTF-8, reused raw buffers and keeps stderr separate',async()=>{
    const stdout=[],stderr=[],copied=[];
    const raw=Buffer.from('🧪 日本語','utf8');
    const code=await runLaoban(['zip','--clip'],{
        writeOut:text=>stdout.push(Buffer.from(text)),
        writeErr:text=>stderr.push(text),
        writeBytes:async bytes=>{stdout.push(Buffer.from(bytes));}
    },(out,error,writeBytes)=>({
        ...nativeCommandServices(out,error,writeBytes),
        zip:async context=>{
            context.output('before ');
            const first=Buffer.from(raw.subarray(0,2));
            await writeBytes(first);first.fill(0);
            await writeBytes(raw.subarray(2));
            error('warning on stderr\n');
            context.output(' after\n');
        },
        copyToClipboard:async text=>{copied.push(text);}
    }));
    assert.equal(code,0);assert.equal(Buffer.concat(stdout).toString('utf8'),'before 🧪 日本語 after\n');
    assert.deepEqual(copied,['before 🧪 日本語 after\n']);assert.deepEqual(stderr,['warning on stderr\n']);
});

test('concurrent invocations keep their clipboard buffers independent',async()=>{
    const a=[],b=[];
    const run=(text,copied,delay)=>runCli(tmpdir(),['zip','--clip'],{
        zip:async context=>{context.output(text+' start\n');await new Promise(resolve=>setTimeout(resolve,delay));context.output(text+' end\n');},
        copyToClipboard:async text=>{copied.push(text);}
    });
    const [one,two]=await Promise.all([run('one',a,15),run('two',b,1)]);
    assert.equal(one.status,0);assert.equal(two.status,0);assert.deepEqual(a,['one start\none end\n']);assert.deepEqual(b,['two start\ntwo end\n']);
});

test('real native script output is copied with console output and global option does not consume --clip after --',async t=>{
    const root=await mkdtemp(join(tmpdir(),'laoban-global-clip-'));t.after(()=>rm(root,{recursive:true,force:true}));
    await mkdir(join(root,'.laoban'));await mkdir(join(root,'a'));
    await writeFile(join(root,'.laoban','laoban.yaml'),JSON.stringify({name:'clip-demo',scripts:{
        emit:{description:'Emit UTF-8 text',script:'global:node emit.cjs'},literal:{description:'Show argument',script:'global:echo ${args0}'}
    }}));
    await writeFile(join(root,'a','module.laoban.yaml'),'name: a\nlanguage: typescript\n');
    await writeFile(join(root,'emit.cjs'),"process.stdout.write('hello 日本語 🧪\\n'); process.stderr.write('child stderr\\n');");
    const copied=[],copyToClipboard=async text=>{copied.push(text);};
    const result=await runCli(root,['emit','--clip'],{copyToClipboard});
    assert.equal(result.status,0,result.stderr);assert.match(result.stdout,/hello 日本語 🧪/);assert.match(result.stdout,/child stderr/);
    assert.deepEqual(copied,[result.stdout]);
    const literal=await runCli(root,['script','literal','--dry-run','--','--clip'],{copyToClipboard});
    assert.equal(literal.status,0,literal.stderr);assert.match(literal.stdout,/--clip/);assert.equal(copied.length,1);
});

test('log selection errors do not copy, but partially streamed logs are diagnostic stdout',async t=>{
    const root=await mkdtemp(join(tmpdir(),'laoban-clip-log-'));t.after(()=>rm(root,{recursive:true,force:true}));
    const dir=join(root,'.laoban','sessions','2026-12-25-011-check','logs','module-a');
    await mkdir(dir,{recursive:true});await writeFile(join(dir,'a.log'),'first 日本語\n');await writeFile(join(dir,'b.log'),'second\n');
    const {localFileAccess}=require('@laoban/filesystem-local');
    const configFiles={...localFileAccess,readBytes:async path=>{
        if(path.endsWith('b.log'))throw Error('cannot read second log');
        return localFileAccess.readBytes(path);
    }};
    const copied=[],copyToClipboard=async text=>{copied.push(text);};
    const normal=await runCli(root,['log'],{copyToClipboard});
    assert.equal(normal.status,0,normal.stderr);assert.match(normal.stdout,/first 日本語/);assert.match(normal.stdout,/second/);
    const all=await runCli(root,['log','--clip'],{copyToClipboard});
    assert.equal(all.status,0,all.stderr);assert.equal(all.stdout,normal.stdout);assert.deepEqual(copied,[normal.stdout]);
    const failed=await runCli(root,['log','--clip'],{configFiles,copyToClipboard});
    assert.notEqual(failed.status,0);assert.match(failed.stderr,/cannot read second log/);assert.match(failed.stdout,/first 日本語/);
    assert.doesNotMatch(failed.stdout,/second/);assert.deepEqual(copied,[normal.stdout,failed.stdout]);
    const noMatch=await runCli(root,['log','--session','missing','--clip'],{copyToClipboard});
    assert.notEqual(noMatch.status,0);assert.equal(noMatch.stdout,'');assert.equal(copied.length,2);
});

const old={schemaVersion:1,session:'2000-01-01-001-check',instance:'old',invocation:'check',script:'test',step:1,directory:'modules/a',
    attribution:{project:'fixture',module:'a',component:null},finishedAt:'2000-01-01T10:00:00Z',succeeded:true,exitCode:0,errors:[],warnings:[],
    metrics:{tests:999,passed:999,suites:99}};

test('metrics --clip tees exact text or JSON once, with filters, and preserves output on clipboard failure',async t=>{
    const root=await mkdtemp(join(tmpdir(),'laoban-metric-clip-'));t.after(()=>rm(root,{recursive:true,force:true}));
    await mkdir(join(root,'.laoban'));await writeFile(join(root,'.laoban','laoban.yaml'),'not read: [');
    const session='2026-12-25-011-check';
    const statuses=[{...old,session,instance:'one',directory:'modules/日本語',
        metrics:{'architecture.hexagonal.cli':13}},{...old,session,instance:'two',script:'compile',metrics:{files:123}}];
    const observationSource=()=>({readStatus:async()=>({value:statuses}),readProfile:async()=>({value:[]})});
    const copied=[],copyToClipboard=async text=>{await Promise.resolve();copied.push(text);};
    const run=(args,overrides={})=>runCli(root,['admin','metrics',...args],{observationSource,copyToClipboard,...overrides});
    for(const args of [[],['--json'],['--script','test'],['--script','test','--json']]){
        const normal=await run(args);assert.equal(normal.code,0,normal.stderr);
        const before=copied.length;
        const clipped=await run([...args,'--clip']);assert.equal(clipped.code,0,clipped.stderr);
        assert.equal(clipped.stdout,normal.stdout);assert.deepEqual(copied.slice(before),[normal.stdout]);
        assert.match(clipped.stdout,/日本語/);
        if(args.includes('--json'))assert.ok(JSON.parse(clipped.stdout).rows.length);
    }
    const normal=await run([]);
    const failed=await run(['--clip'],{copyToClipboard:async()=>{throw Error('clipboard busy');}});
    assert.notEqual(failed.code,0);assert.equal(failed.stdout,normal.stdout);assert.match(failed.stderr,/Copy stdout to clipboard.*clipboard busy/);
    const unavailable=await run(['--clip'],{copyToClipboard:undefined});
    assert.notEqual(unavailable.code,0);assert.equal(unavailable.stdout,normal.stdout);assert.match(unavailable.stderr,/Clipboard output is unavailable/);
    const before=copied.length;
    const readFailure=await run(['--clip'],{observationSource:()=>({readStatus:async()=>({errors:['bad observations']})})});
    assert.notEqual(readFailure.code,0);assert.equal(readFailure.stdout,'');assert.equal(copied.length,before);
    const invalid=await run(['--session','../bad','--clip']);
    assert.notEqual(invalid.code,0);assert.equal(invalid.stdout,'');assert.equal(copied.length,before);
});

test('existing inspection commands all inherit the same global option',async t=>{
    const root=await mkdtemp(join(tmpdir(),'laoban-global-existing-'));t.after(()=>rm(root,{recursive:true,force:true}));
    await mkdir(join(root,'.laoban'));await mkdir(join(root,'a'));
    await writeFile(join(root,'.laoban','laoban.yaml'),'name: demo\n');
    await writeFile(join(root,'.laoban','components.yaml'),'core: {dependsOn: []}\n');
    await writeFile(join(root,'a','module.laoban.yaml'),'name: a\nlanguage: typescript\ncomponent: core\n');
    const copied=[],copyToClipboard=async text=>{copied.push(text);};
    const observationSource=()=>({readStatus:async()=>({value:[old]}),readProfile:async()=>({value:[]})});
    for(const args of [
        ['admin','status','--json'],['admin','profile'],['admin','sessions'],
        ['admin','modules','--json'],['admin','components'],
        ['config','view','--json'],['config','tree'],['admin','architecture','--summary']
    ]){
        const plain=await runCli(root,args,{copyToClipboard,observationSource});
        assert.equal(plain.status,0,args.join(' ')+': '+plain.stderr);
        assert.ok(plain.stdout,args.join(' '));
        const before=copied.length;
        const clipped=await runCli(root,[...args,'--clip'],{copyToClipboard,observationSource});
        assert.equal(clipped.status,0,clipped.stderr);
        assert.equal(clipped.stdout,plain.stdout);
        assert.deepEqual(copied.slice(before),[plain.stdout]);
    }
});

test('clipboard tee preserves a leading BOM, invalid UTF-8 and a truncated final character',async()=>{
    const raw=Buffer.from([0xef,0xbb,0xbf,0xc3,0x28,0xe2,0x82]),stdout=[],copied=[];
    const code=await runLaoban(['zip','--clip'],{
        writeOut:text=>stdout.push(Buffer.from(text)),writeErr:text=>assert.fail(text),
        writeBytes:async bytes=>{stdout.push(Buffer.from(bytes));}
    },(out,error,writeBytes)=>({
        ...nativeCommandServices(out,error,writeBytes),
        zip:async()=>{for(const byte of raw)await writeBytes(Uint8Array.of(byte));},
        copyToClipboard:async text=>{copied.push(text);}
    }));
    assert.equal(code,0);assert.deepEqual(Buffer.concat(stdout),raw);
    assert.deepEqual(copied,[raw.toString('utf8')]);
    assert.equal(copied[0],'\ufeff�(�');
});
