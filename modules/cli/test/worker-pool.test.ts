import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {runCli} from '../test-support/cli-fixture';
test('worker pool commands are registered and destructive removal needs confirmation',async t=>{
    const root=await mkdtemp(join(tmpdir(),'pool-cli-'));t.after(()=>rm(root,{recursive:true,force:true}));
    const help=await runCli(root,['admin','worker','pool','--help']);
    assert.equal(help.status,0,help.stderr);assert.doesNotMatch(help.stdout,/^ +enrol /m);assert.match(help.stdout,/status/);
    const remove=await runCli(root,['admin','worker','pool','remove']);
    assert.notEqual(remove.status,0);assert.match(remove.stderr,/--confirm/);
});


test('SMB and worker setup are separate CLI commands with safe default inputs',async t=>{
    const root=await mkdtemp(join(tmpdir(),'setup-cli-'));t.after(()=>rm(root,{recursive:true,force:true}));
    const smb=await runCli(root,['admin','smb','--help']);
    assert.equal(smb.status,0,smb.stderr);assert.match(smb.stdout,/setup/);assert.match(smb.stdout,/status/);assert.doesNotMatch(smb.stdout,/^ +(?:grant|connect) /m);
    const preview=await runCli(root,['admin','smb','setup','--help']);
    assert.equal(preview.status,0,preview.stderr);assert.match(preview.stdout,/--dry-run/);
    const remove=await runCli(root,['admin','smb','remove']);
    assert.notEqual(remove.status,0);assert.match(remove.stderr,/--confirm/);
    const management=await runCli(root,['admin','worker','--help']);
    assert.equal(management.status,0,management.stderr);
    for(const command of ['install-service','uninstall-service','service-status','start-service','stop-service','restart-service'])
        assert.match(management.stdout,new RegExp('^ +'+command+'[^\\n]+Low-level:', 'm'));
    const worker=await runCli(root,['admin','worker','setup','--help']);
    assert.equal(worker.status,0,worker.stderr);assert.match(worker.stdout,/--directory/);assert.match(worker.stdout,/Windows services/);assert.match(worker.stdout,/Windows\s+access\s+managed\s+separately/);assert.doesNotMatch(worker.stdout,/--enrolment|--smb-user|--winsw/);
    const init=await runCli(root,['admin','worker','pool','init','--help']);
    assert.equal(init.status,0,init.stderr);assert.match(init.stdout,/Windows\s+access\s+managed\s+separately/);assert.match(init.stdout,/--laoban-version/);assert.match(init.stdout,/--winsw-sha256/);
    const calls:(string|undefined)[]=[];
    const setupManagedWorker:NonNullable<Parameters<typeof runCli>[2]>['setupManagedWorker']=async(directory,report)=>{
        calls.push(directory);report('worker registered\n');
    };
    const setup=await runCli(root,['admin','worker','setup'],{setupManagedWorker});
    assert.equal(setup.status,0,setup.stderr);assert.match(setup.stdout,/worker registered/);
    const explicit=await runCli(root,['admin','worker','setup','--directory','DEVPC'],{setupManagedWorker});
    assert.equal(explicit.status,0,explicit.stderr);
    assert.deepEqual(calls,[undefined,'DEVPC']);

});

test('explicit host access commands and worker identity repair are discoverable',async t=>{
    const root=await mkdtemp(join(tmpdir(),'access-cli-'));t.after(()=>rm(root,{recursive:true,force:true}));
    const help=await runCli(root,['admin','worker','access','--help']);
    assert.equal(help.status,0,help.stderr);
    for(const command of ['setup','add','remove','status'])assert.match(help.stdout,new RegExp('^ +'+command,'m'));
    const remove=await runCli(root,['admin','worker','access','remove','worker01']);
    assert.notEqual(remove.status,0);assert.match(remove.stderr,/--confirm/);
    const names:(string|undefined)[]=[];
    const result=await runCli(root,['admin','worker','setup','--access','worker01'],{
        setupManagedWorker:async(_directory,_report,_error,name)=>{names.push(name);}
    });
    assert.equal(result.status,0,result.stderr);assert.deepEqual(names,['worker01']);
});
