import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {assetNames,guiLocation,prepareGuiAssets} from '../src/assets';
import {buildGui} from '../src/build';

test('real browser build produces exactly the served entry assets at an installed location',async t=>{
    const root=await mkdtemp(join(tmpdir(),'laoban packaged assets '));
    t.after(()=>rm(root,{recursive:true,force:true}));
    const entry=join(root,'node_modules','@laoban','gui'),output=join(entry,'gui');
    await buildGui(resolve(__dirname,'..'),output);
    const forbidden=async()=>{throw Error('installed GUI must not build or inspect source');};
    const lease=await prepareGuiAssets(guiLocation(entry),forbidden,forbidden,()=>{});
    assert.equal(lease.directory,output);
    for(const name of assetNames)assert.ok((await readFile(join(output,name))).length>0);
    const html=await readFile(join(output,'index.html'),'utf8');
    assert.match(html,/src="\/app\.js"/);
    assert.match(html,/href="\/app\.css"/);
    const app=await readFile(join(output,'app.js'),'utf8');
    assert.match(app,/\/api\/project/);
    assert.match(app,/\/api\/workers/);
    assert.match(app,/Last observed stage/);
    assert.match(app,/\/api\/sessions/);
    assert.match(app,/Recorded command and module results/);
});
