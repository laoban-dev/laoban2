import {test} from 'node:test';
import assert from 'node:assert/strict';
import {checkedPoolRelease,defaultWinSw,publishedWorkerVersion,resolvePoolRelease,samePoolRelease} from '../src/pool-release';

const legacy={laobanVersion:'2.3.1',managerVersion:'2.3.1',winSwSha256:'a'.repeat(64)};
const noLookup=async()=>{throw Error('unexpected registry lookup');};

test('selects a worker-capable published release rather than Laoban 1 or a mutable tag',()=>{
    assert.equal(publishedWorkerVersion({latest:'1.2.3',next:'2.4.0-alpha.2'}),'2.4.0-alpha.2');
    assert.equal(publishedWorkerVersion({latest:'2.4.1',alpha:'2.5.0-alpha.1'}),'2.4.1');
    assert.equal(publishedWorkerVersion({latest:'2.3.1',rc:'2.10.0-rc.1',beta:'2.4.0-beta.1'}),'2.10.0-rc.1');
    for(const tags of [undefined,{}, {latest:'1.0.0',alpha:'latest'}, {latest:'3.0.0'}])
        assert.throws(()=>publishedWorkerVersion(tags),/No published/);
});
test('new releases share an exact version and a publisher-pinned WinSW artifact',async()=>{
    let calls=0;
    const release=await resolvePoolRelease({},undefined,async()=>{calls++;return '2.4.0-alpha.2';});
    assert.deepEqual(release,{laobanVersion:'2.4.0-alpha.2',managerVersion:'2.4.0-alpha.2',...defaultWinSw});
    assert.equal(calls,1);
    assert.deepEqual(await resolvePoolRelease({},release,noLookup),release);
});
test('legacy pins remain valid and explicit overrides avoid discovery',async()=>{
    assert.deepEqual(await resolvePoolRelease({},legacy,noLookup),legacy);
    assert.deepEqual(await resolvePoolRelease({laobanVersion:'2.4.0',managerVersion:'2.3.1',winswSha256:'A'.repeat(64)},undefined,noLookup),
        {...legacy,laobanVersion:'2.4.0'});
    assert.deepEqual(await resolvePoolRelease({laobanVersion:'2.4.0',winswSha256:defaultWinSw.winSwSha256},undefined,noLookup),
        {laobanVersion:'2.4.0',managerVersion:'2.4.0',...defaultWinSw});
    assert.ok(samePoolRelease({...legacy,winSwSha256:'A'.repeat(64)},legacy));
});
test('rejects malformed pins and mismatched WinSW version/checksum pairs',async()=>{
    assert.throws(()=>checkedPoolRelease({...legacy,winSwVersion:'2.15.0'}),/supported WinSW/);
    await assert.rejects(resolvePoolRelease({laobanVersion:'latest'},undefined,noLookup),/exact/);
    await assert.rejects(resolvePoolRelease({laobanVersion:'2.4.0',winswSha256:'bad'},undefined,noLookup),/checksum/);
});
