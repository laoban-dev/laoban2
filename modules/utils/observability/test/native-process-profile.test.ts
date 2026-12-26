import {test} from 'node:test';
import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import {promisify} from 'node:util';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {newInMemoryProfiling,noProfiling} from '../src';
import {installProcessProfiler,processLabel} from '../../../../.laoban/tools/process-profile';
import {formatTestProcessProfiles} from '../../../../.laoban/tools/process-profile-report';

test('native categories recognise Git commands, shell and Node without exposing arguments',()=>{
    assert.equal(processLabel('execFile',['C:\\Program Files\\Git\\bin\\git.exe',['--no-optional-locks','-C','private repo','-c','token=secret','status']]),'git.status');
    assert.equal(processLabel('execFile',['git',['-C','status','rev-parse','HEAD']]),'git.rev-parse');
    assert.equal(processLabel('execFile',['git',['secret-command']]),'git.other');
    assert.equal(processLabel('spawn',['unknown process',[]]),'other.process');
    assert.equal(processLabel('exec',['pnpm -r run secret']),'shell.pnpm');
    assert.equal(processLabel('spawn',['node -e "secret"',{shell:true}]),'shell.node');
    assert.equal(processLabel('spawn',[process.execPath,['C:\\git\\laoban2\\modules\\cli\\src\\index.ts','secret']]),'node.laoban');
});

test('disabled profiling preserves exact native APIs and never reads the clock',()=>{
    const before=childProcess.execFile;
    const restore=installProcessProfiler({monotonicNanoseconds:()=>{throw Error('unexpected clock read');}},noProfiling);
    assert.equal(childProcess.execFile,before);
    restore();assert.equal(childProcess.execFile,before);
});

test('sync, callback, spawn and promisified child processes are counted once while preserving results and failures',async()=>{
    const original=childProcess.execFile;
    const profiler=newInMemoryProfiling();
    let now=0;
    const restore=installProcessProfiler({monotonicNanoseconds:()=>++now*1e6},profiler.profiling);
    try{
        assert.equal(childProcess.execFileSync(process.execPath,['-e','process.stdout.write("sync")'],{encoding:'utf8'}),'sync');
        const spawned=childProcess.spawnSync(process.execPath,['-e','process.exit(7)']);
        assert.equal(spawned.status,7);
        const callback=await new Promise<string>((resolve,reject)=>childProcess.execFile(process.execPath,['-e','process.stdout.write("async")'],{encoding:'utf8'},
            (error,stdout)=>error?reject(error):resolve(stdout)));
        assert.equal(callback,'async');
        const promise=promisify(childProcess.execFile)(process.execPath,['-e','process.stdout.write("promise")'],{encoding:'utf8'});
        assert.ok(promise.child instanceof childProcess.ChildProcess);
        assert.equal((await promise).stdout,'promise');
        const child=childProcess.spawn(process.execPath,['-e','process.exit(0)']);
        await new Promise<void>(resolve=>child.once('close',()=>resolve()));
        assert.throws(()=>childProcess.execFileSync(process.execPath,['-e','process.exit(4)']),{status:4});
        const failed=promisify(childProcess.execFile)(process.execPath,['-e','process.exit(8)']);
        await assert.rejects(failed,{code:8});
        assert.equal(profiler.snapshot().get('node.process')?.length,7);
        assert.ok(profiler.snapshot().get('node.process')?.every(ns=>ns>=0));
    }finally{restore();}
    assert.equal(childProcess.execFile,original);
});

test('profile summary reuses measured operations and separates elapsed and cumulative totals',()=>{
    const report=formatTestProcessProfiles([
        {file:'fast.test.ts',elapsedNs:1e9,samples:[['git.status',[35e6]]]},
        {file:'slow.test.ts',elapsedNs:2e9,samples:[['git.status',[40e6,50e6]],['node.laoban',[900e6]]]}
    ],2e9);
    assert.match(report,/2000.00ms elapsed; 2 test process profile/);
    assert.match(report,/Git: 3 calls, 125.00ms cumulative; other: 1 calls, 900.00ms cumulative/);
    assert.match(report,/git.status\s+3\s+125.000\s+41.667/);
    assert.match(report,/node.laoban\s+1\s+900.000/);
    assert.match(report,/slow.test.ts\s+2000.00\s+2\s+90.00\s+1\s+900.00/);
    assert.ok(report.indexOf('slow.test.ts')<report.indexOf('fast.test.ts'));
});

test('shell exec promises, synchronous shell and fork retain their contracts',async t=>{
    const root=await mkdtemp(join(tmpdir(),'laoban-profile-fork-'));
    t.after(()=>rm(root,{recursive:true,force:true}));
    const script=join(root,'child.cjs');
    await writeFile(script,'process.exit(0)');
    const profiler=newInMemoryProfiling();
    let now=0;
    const restore=installProcessProfiler({monotonicNanoseconds:()=>++now*1e6},profiler.profiling);
    try{
        assert.match(childProcess.execSync('git --version',{encoding:'utf8'}),/^git version/);
        assert.match((await promisify(childProcess.exec)('git --version')).stdout,/^git version/);
        const child=childProcess.fork(script,[],{execArgv:[],stdio:['ignore','ignore','ignore','ipc']});
        assert.equal(await new Promise(resolve=>child.once('close',resolve)),0);
        assert.equal(profiler.snapshot().get('shell.git')?.length,2);
        assert.equal(profiler.snapshot().get('node.fork')?.length,1);
    }finally{restore();}
});
