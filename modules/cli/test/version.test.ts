import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdir,mkdtemp,writeFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {runCli,runCliProcess} from '../test-support/cli-fixture';

test('standalone version works outside a project and inside a versioned or unversioned project',async t=>{
    const root=await mkdtemp(join(tmpdir(),'laoban-version-project-'));
    t.after(()=>rm(root,{recursive:true,force:true}));
    // Isolate from any real workspace above the OS temporary directory.
    await mkdir(join(root,'.laoban','worker-communication'),{recursive:true});
    const runtime={discoverPnpmVersion:async()=>'12.30.1'};
    const outside=await runCli(root,['--version'],runtime);
    assert.equal(outside.status,0,outside.stderr);
    assert.match(outside.stdout,/^Laoban: locally\nNode.js: /);
    assert.match(outside.stdout,/\nV8: .+\nOS: .+\nArchitecture: .+\npnpm: 12.30.1\nProject: not found/);
    for(const args of [['version'],['-V']]){
        assert.deepEqual(await runCli(root,args,runtime),outside);
    }
    const unavailable=await runCli(root,['version'],{discoverPnpmVersion:async()=>{throw Error('pnpm unavailable');}});
    assert.equal(unavailable.status,0,unavailable.stderr);
    assert.match(unavailable.stdout,/pnpm: unavailable\nProject: not found/);
    await mkdir(join(root,'module'));
    await writeFile(join(root,'.laoban','laoban.yaml'),'name: demo\n');
    const without=await runCli(join(root,'module'),['-V'],runtime);
    assert.equal(without.status,0,without.stderr);
    assert.match(without.stdout,/Project: demo — unversioned/);
    await writeFile(join(root,'.laoban','version.yaml'),'version: "4.3.2"\nalpha: 0\nbeta: 0\nrc: 0\n');
    // Invalid module knowledge cannot prevent reporting the project's own version.
    await writeFile(join(root,'module','module.laoban.yaml'),'invalid module');
    let clipboard='';
    const versioned=await runCli(join(root,'module'),['--version','--clip'],{
        ...runtime,copyToClipboard:async text=>{clipboard=text;}
    });
    assert.equal(versioned.status,0,versioned.stderr);
    assert.match(versioned.stdout,/Project: demo — 4.3.2/);
    assert.equal(clipboard,versioned.stdout);
    await writeFile(join(root,'.laoban','version.yaml'),'version: broken');
    const invalid=await runCli(root,['--version'],runtime);
    assert.equal(invalid.status,0,invalid.stderr);
    assert.match(invalid.stdout,/Project: demo — version unavailable/);
    const help=await runCli(root,['--help'],runtime);
    assert.match(help.stdout,/version\s+Show Laoban.*--version/);
    await writeFile(join(root,'.laoban','laoban.yaml'),'[broken');
    const broken=await runCli(root,['version'],runtime);
    assert.equal(broken.status,0,broken.stderr);
    assert.match(broken.stdout,/Laoban: locally/);
    assert.match(broken.stdout,/Project: unavailable/);
});

test('script-specific version remains an argument instead of invoking the root version report',async()=>{
    const result=await runCliProcess(join(__dirname,'../../..'),['verifyPublish','--build','--version','2.2.0','--dry-run','--full']);
    assert.equal(result.status,0,result.stderr);
    assert.match(result.stdout,/@laoban\/planned-graph@2\.2\.0/);
    assert.doesNotMatch(result.stdout,/Laoban: locally/);
});

test('real process reports installed or local runtime versions outside a workspace',async t=>{
    const cwd=await mkdtemp(join(tmpdir(),'laoban-version-outside-'));
    t.after(()=>rm(cwd,{recursive:true,force:true}));
    await mkdir(join(cwd,'.laoban','worker-workspaces'),{recursive:true});
    const nested=join(cwd,'Temp');await mkdir(nested);
    for(const args of [['version'],['--version']]){
        const result=runCliProcess(nested,args);
        assert.equal(result.status,0,result.stderr);
        assert.match(result.stdout,/^Laoban: locally\nNode.js: /);
        assert.match(result.stdout,/Project: not found/);
    }
});
