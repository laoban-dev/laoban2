import {deliveryFixture,runCli} from '../../test-support/typed-fixture';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile,access} from 'node:fs/promises';
import {join} from 'node:path';
import {base,first,second,combined,commit} from '../../test-support/three-way-delivery-support';

test('second receive merges the first committed change while its normal check is still running',async t=>{
    const f=await deliveryFixture(runCli,t,{verificationScript:temp=>`
        const fs=require('node:fs'),path=require('node:path');
        const source=fs.readFileSync('source.txt','utf8');
        if(source.includes('concurrent second'))process.exit(0);
        const root=${JSON.stringify(temp)};
        fs.writeFileSync(path.join(root,'first-check-started'),'started');
        const start=Date.now();
        const timer=setInterval(()=>{
            if(fs.existsSync(path.join(root,'release-check'))){clearInterval(timer);process.exit(0);}
            if(Date.now()-start>30000){clearInterval(timer);process.exit(99);}
        },25);
    `});
    const {writeFile}=await import('node:fs/promises');
    await f.put('source.txt',base);commit(f,'baseline');
    const one=await f.make('one.zip',{},'source.txt',first);
    const two=await f.make('two.zip',{change:{id:'second',attempt:1}},'source.txt',second);
    const running=f.run('receive','--file',one);
    try{
        let started=false;
        for(let i=0;i<300;i++){
            try{await access(join(f.temp,'first-check-started'));started=true;break;}
            catch{await new Promise(resolve=>setTimeout(resolve,50));}
        }
        assert.ok(started,'first ordinary check started');
        const revision=f.sha();
        await assert.rejects(access(join(f.root,'.laoban','state','delivery.lock')),{code:'ENOENT'});
        const out=await f.ok('receive','--file',two);
        assert.match(out,/Concurrent changes merged automatically/);assert.match(out,/check PASSED/);
        assert.equal(f.git('rev-parse','HEAD^'),revision);
        assert.equal(await readFile(join(f.root,'source.txt'),'utf8'),combined);
        await writeFile(join(f.temp,'release-check'),'');
        const finished=await running;
        assert.equal(finished.status,0,finished.stderr);
        assert.match(finished.stdout,/HEAD changed/);
    }finally{await writeFile(join(f.temp,'release-check'),'');await running;}
});
