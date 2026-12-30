import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {runCli} from '../test-support/cli-fixture';
import {filesystemManagerStore,evidenceCodec,defaultPool} from '@laoban/node-manager';
import {renameLocalFile} from '@laoban/filesystem-local';

test('manager commands use the existing Commander application and authenticated filesystem evidence',async t=>{
    const root=await mkdtemp(join(tmpdir(),'laoban manager cli '));t.after(()=>rm(root,{recursive:true,force:true}));
    const privateKey=join(root,'private.pem'),publicKey=join(root,'public.pem'),management=join(root,'management');
    const keys=await runCli(root,['admin','worker','manager','keygen','--private-key',privateKey,'--public-key',publicKey]);
    assert.equal(keys.status,0,keys.stderr);
    const store=filesystemManagerStore(management,renameLocalFile,await evidenceCodec(privateKey,true));
    await store.publish({name:'worker1',timestamp:Date.now(),managerVersion:'1.0.0'});
    const list=await runCli(root,['admin','worker','manager','list','--management',management,'--evidence-key',publicKey,'--json']);
    assert.equal(list.status,0,list.stderr);assert.match(list.stdout,/"name": "worker1"/);
    const diagnostics=await runCli(root,['admin','worker','manager','diagnostics','worker1','--management',management,'--evidence-key',publicKey]);
    assert.equal(diagnostics.status,0,diagnostics.stderr);assert.match(diagnostics.stdout,/"name": "worker1"/);
    assert.deepEqual(await store.requests('worker1'),[]);
    const unfinished=join(root,'unfinished-pool');await mkdir(unfinished);
    const missing=await runCli(root,['admin','worker','manager','list','--management',management],{discoverPool:()=>defaultPool(unfinished)});
    assert.notEqual(missing.status,0);assert.match(missing.stderr,/evidence-key/);
    const invalid=await runCli(root,['admin','worker','manager','update','worker1','--management',management,'--evidence-key',publicKey,'--key',privateKey,'--version','latest']);
    assert.notEqual(invalid.status,0);assert.match(invalid.stderr,/Invalid management request/);
    assert.deepEqual(await store.requests('worker1'),[]);
});
