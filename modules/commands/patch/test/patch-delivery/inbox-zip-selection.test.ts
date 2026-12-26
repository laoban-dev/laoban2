import {fixture} from '../../test-support/typed-fixture';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {writeFile,utimes,truncate} from 'node:fs/promises';
import {join} from 'node:path';
import {encodeArchive} from '@laoban/zip-io';
import {bytes} from '../../test-support/patch-delivery-support';
import type {Inbox} from '../../test-support/typed-fixture';

test('inbox scans newest ZIPs without a filename restriction, ignores unrelated archives, and preserves explicit selection',async t=>{
    const f=await fixture(t);
    await f.put('.laoban/config.yaml',JSON.stringify({patches:{directory:f.incoming,scanLimit:5}}));
    const old=await f.make('old-patch.zip',{change:{id:'old',attempt:1}});
    const eligible=await f.make('current-PATCH.ZIP',{change:{id:'current',attempt:1}});
    const newest=await f.make('newest-patch.zip',{change:{id:'newest',attempt:1}},'other.txt');
    const notNamed=await f.make('ordinary-delivery.zip',{change:{id:'not-named',attempt:1}});
    const irrelevant=join(f.incoming,'ordinary-patch.zip');
    // Normal ZIP with a directory entry. Encoder disallows directory members,
    // so replace a same-length name in both local and central headers.
    const ordinary=Buffer.from(await encodeArchive([{path:'modulesX',bytes:bytes(''),modifiedAt:new Date(2000,0,1)}]));
    for(let i=0;(i=ordinary.indexOf('modulesX',i))!==-1;i+=8)ordinary[i+7]=47;
    await writeFile(irrelevant,ordinary);
    const huge=join(f.incoming,'huge-patch.zip');await writeFile(huge,'not a ZIP');await truncate(huge,65*1024*1024);
    for(const [path,n] of [[old,1],[eligible,2],[newest,3],[irrelevant,4],[huge,5],[notNamed,6]] as const)await utimes(path,n,n);
    const result=(JSON.parse(await f.ok('inbox','--json')) as Inbox);
    assert.deepEqual(result.deliveries.map(d=>d.manifest.change.id),['not-named','newest','current']);
    const output=await f.ok('inbox');assert.match(output,/NEW  ordinary-delivery\.zip/);assert.doesNotMatch(output,/INVALID|huge|old/);
    assert.match(await f.ok('inbox','--file',old),/NEW  old-patch\.zip/);
    assert.match(await f.ok('inbox','--file',notNamed),/NEW  ordinary-delivery\.zip/);
    assert.match(await f.ok('inbox','--file',irrelevant),/INVALID/);
    await f.ok('receive','--file',notNamed);assert.match(f.git('log','-1','--format=%B'),/Change-Id: not-named/);assert.equal(f.git('status','--porcelain'),'');
});
