import {runCli,fixture} from '../../test-support/typed-fixture';
import {nativeDeliveryAccess,gitProjectRoot} from '@laoban/node-git';
import {test} from 'node:test';
import {parsePatchIds} from '../../src/patch-ids';
import assert from 'node:assert/strict';
import {type ThreadView,pause} from '../../test-support/patch-delivery-support';

test('concurrent receives wait briefly for the actual Git transaction and refresh HEAD under lock',async t=>{
    const f=await fixture(t),one=await f.make('one.zip'),two=await f.make('two.zip',{thread:{id:'other',title:'Other'},change:{id:'second',attempt:1}},'other.txt','next\n');
    const adapter=nativeDeliveryAccess(gitProjectRoot);
    let release!:()=>void,entered!:()=>void;const gate=new Promise<void>(r=>release=r),started=new Promise<void>(r=>entered=r);
    const first=runCli(f.root,['patch','receive','--file',one],{patchAccess:{...adapter,commit:async(...args)=>{entered();await gate;return adapter.commit(...args);}}});
    await started;
    const second=f.run('receive','--file',two);
    try{await pause(150);assert.equal(f.git('log','-1','--format=%s'),'initial');}
    finally{release();}
    const [r1,r2]=await Promise.all([first,second]);
    assert.equal(r1.status,0,r1.stderr);assert.equal(r2.status,0,r2.stderr);
    assert.equal(f.git('rev-list','--count','HEAD'),'3');
    assert.equal(f.git('status','--porcelain'),'');
    const registry=parsePatchIds(await adapter.readPatchIds(f.root))!;
    const history=JSON.parse(await f.ok('status','--all','--json')) as {rows:{filename:string;number:number}[]};
    const firstNumber=history.rows.find(r=>r.filename==='one.zip')!.number,secondNumber=history.rows.find(r=>r.filename==='two.zip')!.number;
    assert.ok(secondNumber>firstNumber);
    assert.deepEqual(registry,{version:1,next:secondNumber+1});
    const threads=(JSON.parse(await f.ok('threads','--json')) as ThreadView[]);
    // The Git operations are serialised, but the checks are intentionally not.
    // A fast second commit can make the first check inconclusive.
    assert.equal(threads.find(x=>x.id==='other')!.check.state,'passed');
    assert.equal(threads.find(x=>x.id==='review')!.check.state,
        r1.stdout.includes('result is not proof for a single revision')?'inconclusive':'passed');
});
