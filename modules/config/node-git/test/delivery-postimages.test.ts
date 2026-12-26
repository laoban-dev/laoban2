import {test, type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {mkdtemp,mkdir,readFile,writeFile,rm,readdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import {gunzipSync} from 'node:zlib';
import {nativeDeliveryAccess} from '../src/delivery';

const access=nativeDeliveryAccess(async directory=>directory);
interface Archive {
    readonly archive:string;
    readonly patch:string;
    readonly patchSha256:string;
    readonly files:Readonly<Record<string,readonly [mode:string,blob:string]>>;
    readonly oldBlobs:readonly string[];
}
const fixture=join(__dirname,'fixtures','failed-deliveries-2026-12-25');
const corpus=JSON.parse(gunzipSync(readFileSync(fixture+'.json.gz')).toString('utf8')) as {archives:readonly Archive[]};
const pack=readFileSync(fixture+'.pack');

async function repository(t:TestContext){
    const root=await mkdtemp(join(tmpdir(),'laoban-postimages-'));
    t.after(()=>rm(root,{recursive:true,force:true}));
    const git=(args:readonly string[],input?:Uint8Array)=>execFileSync('git',['--no-optional-locks','-C',root,...args],
        {input,stdio:['pipe','pipe','pipe'],maxBuffer:16*1024*1024});
    const text=(...args:string[])=>git(args).toString('utf8').trim();
    git(['init','-q']);git(['config','user.name','Fixture']);git(['config','user.email','fixture@example.invalid']);
    git(['config','commit.gpgsign','false']);git(['config','core.autocrlf','false']);
    const put=async(path:string,bytes:Uint8Array|string)=>{
        const file=join(root,path);await mkdir(dirname(file),{recursive:true});await writeFile(file,bytes);
    };
    await put('.gitattributes','* text=auto eol=lf\n');
    const commit=()=>{git(['add','-A']);git(['commit','-qm','fixture']);return text('rev-parse','HEAD');};
    const diff=()=>git(['diff','--cached','--binary','--full-index','--no-renames']);
    const unchanged=async(revision:string,index:Buffer)=>{
        assert.equal(text('rev-parse','HEAD'),revision);
        assert.deepEqual(await readFile(join(root,'.git','index')),index);
        assert.equal(text('status','--porcelain'),'');
        assert.deepEqual((await readdir(join(root,'.git'))).filter(n=>n.startsWith('laoban-merge-')||n.startsWith('laoban-patch-')),[]);
    };
    return {root,git,text,put,commit,diff,unchanged};
}

async function historical(t:TestContext,archive:Archive){
    const f=await repository(t);
    // Real Git blobs from the archived snapshots, not handwritten replacements.
    f.git(['index-pack','--stdin'],pack);
    for(const [path,[mode,blob]] of Object.entries(archive.files)){
        await f.put(path,f.git(['cat-file','blob',blob]));
        if(mode==='100755'){f.git(['add','--',path]);f.git(['update-index','--chmod=+x','--',path]);}
    }
    const revision=f.commit();
    for(const [path,[mode,blob]] of Object.entries(archive.files))
        assert.equal(f.text('ls-tree',revision,'--',path),mode+' blob '+blob+'\t'+path);
    const patch=Buffer.from(archive.patch,'base64');
    assert.equal(createHash('sha256').update(patch).digest('hex'),archive.patchSha256);
    return {...f,revision,patch};
}

const expected031=[
    '.laoban/bundles/jest.yaml','.laoban/bundles/node-test.yaml','.laoban/reporters/node-test-json.mjs',
    'demos/typescript/.laoban/bundles/jest.yaml','demos/typescript/.laoban/bundles/node-test.yaml',
    'demos/typescript/.laoban/reporters/node-test-json.mjs','modules/capabilities/node-session/src/index.ts',
    'modules/capabilities/session/src/index.ts','modules/cli/src/commands.ts','modules/commands/patch/src/attention.ts',
    'modules/commands/patch/src/patch-sessions.ts','modules/commands/patch/test/failure-report.test.mjs',
    'modules/commands/patch/test/patch-delivery.test.mjs','modules/commands/script/README.md',
    'modules/commands/script/src/failure-report.ts','modules/commands/script/src/index.ts',
    'modules/commands/script/src/script-command.ts','modules/commands/script/src/script-results.ts',
    'modules/commands/script/test/failure-report.test.mjs','modules/commands/workflows/test/script-results.test.mjs'
];
const archive031=corpus.archives.find(a=>a.archive.endsWith('-031'))!;

for(const archive of corpus.archives)test('actual failed delivery '+archive.archive,async t=>{
    const f=await historical(t,archive);
    const index=await readFile(join(f.root,'.git','index'));
    const original=Buffer.from(f.patch);
    const direct=await access.applyCheck(f.root,f.patch);
    if(archive.archive.endsWith('-009'))assert.equal(direct,null,'normalised line endings already solve this delivery');
    else assert.ok(direct,'original delivery is not directly applicable');
    const result=await access.mergePatch(f.root,f.revision,f.patch);
    assert.equal(result.kind,'failed',JSON.stringify(result));
    assert.deepEqual(result.alreadyPresent??[],archive===archive031?expected031:[]);
    if(archive===archive031){
        assert.deepEqual(result.conflicts,['modules/commands/patch/src/index.ts']);
        for(const path of expected031)assert.ok(!result.problem.includes(path+'\n')&&!result.problem.includes("'"+path+"'"),path);
    }
    assert.deepEqual(f.patch,original);
    await f.unchanged(f.revision,index);
});

test('actual archive 031: integrate the remaining new file without reapplying the 20 present files',async t=>{
    const f=await historical(t,archive031);
    const newPath='modules/config/node-git/test/delivery-three-way.test.mjs';
    // A subset of the original delivery, with its original full-index sections.
    const sections=f.patch.toString('latin1').split(/(?<=\n)(?=diff --git )/);
    const wanted=[...expected031,newPath];
    const patch=Buffer.from(sections.filter(section=>wanted.some(path=>section.startsWith('diff --git a/'+path+' b/'+path+'\n'))).join(''),'latin1');
    assert.equal(patch.toString('latin1').split(/(?<=\n)(?=diff --git )/).length,21);
    assert.ok(await access.applyCheck(f.root,patch));
    const index=await readFile(join(f.root,'.git','index'));
    const result=await access.mergePatch(f.root,f.revision,patch);
    assert.equal(result.kind,'merged',JSON.stringify(result));
    assert.deepEqual(result.alreadyPresent,expected031);
    await f.unchanged(f.revision,index);
    await access.apply(f.root,result.patch);
    assert.equal(await access.tree(f.root),result.tree);
    assert.equal(f.text('diff','--cached','--name-only'),newPath);
    assert.match(await readFile(join(f.root,newPath),'utf8'),/three-way merges nearby independent edits/);
});

test('full postimage and mode, not a matching hunk or blob at another path, are required',async t=>{
    const f=await repository(t);
    await f.put('a space.txt','start\nold\nend\n');
    await f.put('b.txt','start\nold\nend\n');
    await f.put('c.txt','obsolete\n');
    f.commit();
    await f.put('a space.txt','start\nnew\nend\n');
    await f.put('b.txt','start\nnew\nend\n');
    await f.put('c.txt','replacement\n');
    f.git(['add','-A']);const patch=f.diff();f.git(['restore','--source=HEAD','--staged','--worktree','--','.']);
    await f.put('a space.txt','start\nnew\nend\nextra concurrent content\n');
    await f.put('other.txt','replacement\n');
    await f.put('b.txt','start\nnew\nend\n');
    const revision=f.commit(),index=await readFile(join(f.root,'.git','index'));
    const result=await access.mergePatch(f.root,revision,patch);
    assert.equal(result.kind,'merged',JSON.stringify(result));
    assert.deepEqual(result.alreadyPresent,['b.txt']);
    await f.unchanged(revision,index);
    await access.apply(f.root,result.patch);
    assert.equal(await readFile(join(f.root,'a space.txt'),'utf8'),'start\nnew\nend\nextra concurrent content\n');
    assert.equal(await readFile(join(f.root,'c.txt'),'utf8'),'replacement\n');
    assert.equal(f.text('diff','--cached','--name-only'),'c.txt');
});

test('exact new binary file is recognised and all-present delivery creates no delta',async t=>{
    const f=await repository(t);f.commit();
    const bytes=Buffer.from([0,1,255,13,10,0,9]);
    await f.put('binary file.dat',bytes);f.git(['add','-A']);const patch=f.diff();
    const revision=f.commit(),index=await readFile(join(f.root,'.git','index'));
    assert.ok(await access.applyCheck(f.root,patch));
    const result=await access.mergePatch(f.root,revision,patch);
    assert.deepEqual(result,{kind:'unchanged',alreadyPresent:['binary file.dat']});
    await f.unchanged(revision,index);
});

test('abbreviated hashes, changed modes and stale postimage headers are not treated as evidence',async t=>{
    const f=await repository(t);await f.put('file.txt','old\n');f.commit();
    await f.put('file.txt','new\n');f.git(['add','-A']);const patch=f.diff();
    const revision=f.commit();
    const abbreviated=Buffer.from(patch.toString().replace(/^index ([a-f0-9]{7})[a-f0-9]+\.\.([a-f0-9]{7})[a-f0-9]+/m,'index $1..$2'));
    const stale=Buffer.from(patch.toString().replace(/^\+new$/m,'+different'));
    for(const candidate of [abbreviated,stale]){
        const result=await access.mergePatch(f.root,revision,candidate);
        assert.deepEqual(result.alreadyPresent??[],[]);
    }
    // Update the committed executable bit without relying on Windows chmod.
    f.git(['update-index','--chmod=+x','file.txt']);
    f.git(['commit','-qm','mode changed']);
    const result=await access.mergePatch(f.root,f.text('rev-parse','HEAD'),patch);
    assert.deepEqual(result.alreadyPresent??[],[]);
});
