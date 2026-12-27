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
const additionalBlobs=readFileSync(join(__dirname,'fixtures','conflict-regression-blobs.pack'));
interface ExpectedRebase {
    readonly expectedFrom:string;
    readonly revision:string;
    readonly files:Readonly<Record<string,{readonly blob:string;readonly sha256:string}>>;
}
const successfulRebases=JSON.parse(readFileSync(join(__dirname,'fixtures','successful-rebases-2026-12-25.json'),'utf8')) as Readonly<Record<string,ExpectedRebase>>;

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

// The archive supplies the complete identities of the touched files, and
// index-pack has already restored the actual blobs. Materialise that tree in
// one batch instead of starting Git twice per file. Index modes are portable
// even on Windows, where the working tree cannot represent executable bits.
function materialiseTree(f:Awaited<ReturnType<typeof repository>>,files:Archive['files']){
    f.git(['add','--','.gitattributes']);
    const indexInfo=Object.entries(files).map(([path,[mode,blob]])=>mode+' '+blob+'\t'+path+'\0').join('');
    f.git(['update-index','-z','--index-info'],Buffer.from(indexInfo));
    f.git(['checkout-index','--all','--force']);
    f.git(['commit','-qm','fixture']);
    const revision=f.text('rev-parse','HEAD');
    const entries=f.git(['ls-tree','-r','-z',revision]).toString('utf8').split('\0').filter(Boolean);
    const expected=Object.entries(files).map(([path,[mode,blob]])=>mode+' blob '+blob+'\t'+path);
    // The fixture's own line-ending policy is the only extra tracked file.
    const fixturePolicy=!Object.hasOwn(files,'.gitattributes');
    assert.equal(entries.length,expected.length+(fixturePolicy?1:0));
    assert.deepEqual(entries.filter(entry=>!fixturePolicy||entry.slice(entry.indexOf('\t')+1)!=='.gitattributes').sort(),expected.sort());
    assert.equal(f.text('status','--porcelain'),'');
    return revision;
}

async function historical(t:TestContext,archive:Archive){
    const f=await repository(t);
    // Real Git blobs from the archived snapshots, not handwritten replacements.
    f.git(['index-pack','--stdin'],pack);
    if(archive.archive.endsWith('-021')||archive.archive.endsWith('-26-002'))f.git(['index-pack','--stdin'],additionalBlobs);
    const revision=materialiseTree(f,archive.files);
    const patch=Buffer.from(archive.patch,'base64');
    assert.equal(createHash('sha256').update(patch).digest('hex'),archive.patchSha256);
    return {...f,revision,patch};
}

test('batched fixture restores nested names, binary bytes and executable index modes',async t=>{
    const f=await repository(t);
    const binary=Buffer.from([0,1,255,13,10,0,9]);
    const text='hello £ 雪\n';
    const oid=(bytes:Uint8Array|string)=>f.git(['hash-object','-w','--stdin'],typeof bytes==='string'?Buffer.from(bytes):bytes).toString('utf8').trim();
    const files={
        'nested path/binary file.dat':['100644',oid(binary)],
        'nested path/executable £.txt':['100755',oid(text)]
    } as const;
    const revision=materialiseTree(f,files);
    assert.equal(f.text('rev-parse','HEAD'),revision);
    assert.deepEqual(await readFile(join(f.root,'nested path/binary file.dat')),binary);
    assert.equal(await readFile(join(f.root,'nested path/executable £.txt'),'utf8'),text);
    assert.equal(f.text('status','--porcelain'),'');
});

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
    assert.deepEqual(result.alreadyPresent??[],archive===archive031?expected031:[]);
    assert.deepEqual(f.patch,original);
    await f.unchanged(f.revision,index);
    const expected=successfulRebases[archive.archive.slice(-3)];
    if(expected){
        assert.equal(result.kind,'merged',JSON.stringify(result));
        await access.apply(f.root,result.patch);
        assert.equal(await access.tree(f.root),result.tree);
        // These expected Git blob IDs AND SHA-256 digests were measured from
        // the actual later successful snapshots, not from our merge output.
        assert.deepEqual(f.git(['diff','--cached','--name-only','-z']).toString('utf8').split('\0').filter(Boolean).sort(),
            Object.keys(expected.files).sort());
        for(const [path,identity] of Object.entries(expected.files)){
            assert.equal(f.text('rev-parse',':'+path),identity.blob,path+' from '+expected.expectedFrom);
            assert.equal(createHash('sha256').update(await readFile(join(f.root,path))).digest('hex'),identity.sha256,path);
        }
        for(const path of result.alreadyPresent??[])assert.equal(f.text('diff','--cached','--',path),'',path);
    }else{
        assert.equal(result.kind,'failed',JSON.stringify(result));
        if(archive.archive.endsWith('-020'))assert.deepEqual(result.conflicts,['modules/capabilities/script-runner/src/invocation.ts']);
        if(archive.archive.endsWith('-021'))assert.ok(result.conflicts.includes('.laoban/bundles/typescript.yaml'));
        if(archive.archive.endsWith('-030'))assert.deepEqual(result.conflicts,['modules/commands/patch/src/index.ts','modules/commands/patch/src/patch-sessions.ts']);
    }
});

test('actual repeated fresh-process delivery: new worker change adds a genuine third conflict',async t=>{
    const repeated=JSON.parse(readFileSync(join(__dirname,'fixtures','repeated-delivery-2026-12-26.json'),'utf8')) as
        Omit<Archive,'patch'|'oldBlobs'> & {readonly patchFrom:string;readonly revision:string};
    const original=corpus.archives.find(archive=>archive.archive===repeated.patchFrom)!;
    assert.equal(repeated.patchSha256,original.patchSha256,'the repeated delivery contained identical original patch bytes');
    const f=await historical(t,{...repeated,patch:original.patch,oldBlobs:original.oldBlobs});
    const index=await readFile(join(f.root,'.git','index'));
    const result=await access.mergePatch(f.root,f.revision,f.patch);
    assert.equal(result.kind,'failed',JSON.stringify(result));
    assert.deepEqual(result.conflicts,['modules/cli/src/commands.ts','modules/commands/patch/src/index.ts','modules/commands/patch/src/patch-sessions.ts']);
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

const testBase="import {test} from 'node:test';\n\ntest('existing',()=>{});\n";
const appendTest=(name:string,body='')=>"\ntest('"+name+"',()=>{"+body+"});\n";
async function conflictingChange(t:TestContext,path:string,base:string,current:string,incoming:string){
    const f=await repository(t);await f.put(path,base);f.commit();
    await f.put(path,incoming);f.git(['add','-A']);const patch=f.diff();
    f.git(['restore','--source=HEAD','--staged','--worktree','--','.']);
    await f.put(path,current);const revision=f.commit();
    const index=await readFile(join(f.root,'.git','index'));
    const original=Buffer.from(patch);
    const result=await access.mergePatch(f.root,revision,patch);
    assert.deepEqual(patch,original);
    await f.unchanged(revision,index);
    return {...f,revision,result};
}

test('append-only independent tests retain current order and every incoming test',async t=>{
    const path='example.test.ts',left=appendTest('left'),right=appendTest('right')+appendTest('another');
    const f=await conflictingChange(t,path,testBase,testBase+left,testBase+right);
    assert.equal(f.result.kind,'merged',JSON.stringify(f.result));
    await access.apply(f.root,f.result.patch);
    assert.equal(await readFile(join(f.root,path),'utf8'),testBase+left+right);
    assert.equal(await access.tree(f.root),f.result.tree);
});

// Representative rejection cases still prove that the real Git adapter
// refuses an unresolved conflict; the full rule matrix lives in the pure suite.
for(const [name,path,left,right] of [
    ['same test name with different bodies','example.test.ts',appendTest('same','console.log(1);'),appendTest('same','console.log(2);')],
    ['production file','example.ts',appendTest('left'),appendTest('right')],
] as const)test('does not resolve '+name,async t=>{
    const f=await conflictingChange(t,path,testBase,testBase+left,testBase+right);
    assert.equal(f.result.kind,'failed',JSON.stringify(f.result));
    assert.deepEqual(f.result.conflicts,[path]);
});

const interfaceBase="export interface Delivery {\n    subject?: string;\n}\n";
const members=(suffix:string)=>interfaceBase.replace('subject?: string;','subject?: string;'+suffix);
test('incorporated optional interface fields preserve independent edits outside the conflicted region',async t=>{
    const base=interfaceBase+"\nexport const count=1;\n",path='declarations.ts';
    const current=members(' report?: string;')+"\nexport const count=1;\n";
    const incoming=members(' report?: string; integration?: boolean;')+"\nexport const count=2;\n";
    const f=await conflictingChange(t,path,base,current,incoming);
    assert.equal(f.result.kind,'merged',JSON.stringify(f.result));
    await access.apply(f.root,f.result.patch);
    assert.equal(await readFile(join(f.root,path),'utf8'),incoming);
});

test('current already contains all optional additions, no empty commit needed',async t=>{
    const f=await conflictingChange(t,'declarations.ts',interfaceBase,members(' report?: string; integration?: boolean;'),members(' report?: string;'));
    assert.equal(f.result.kind,'unchanged',JSON.stringify(f.result));
});

test('does not resolve competing optional fields',async t=>{
    const path='declarations.ts';
    const f=await conflictingChange(t,path,interfaceBase,members(' report?: string;'),members(' integration?: boolean;'));
    assert.equal(f.result.kind,'failed',JSON.stringify(f.result));
    assert.deepEqual(f.result.conflicts,[path]);
});

test('one resolvable file never hides another genuine conflict or stages a partial delivery',async t=>{
    const f=await repository(t);const path='a.test.ts',other='z.txt';
    await f.put(path,testBase);await f.put(other,'base\n');f.commit();
    await f.put(path,testBase+appendTest('incoming'));await f.put(other,'incoming\n');
    f.git(['add','-A']);const patch=f.diff();f.git(['restore','--source=HEAD','--staged','--worktree','--','.']);
    await f.put(path,testBase+appendTest('current'));await f.put(other,'current\n');const revision=f.commit();
    const index=await readFile(join(f.root,'.git','index'));
    const result=await access.mergePatch(f.root,revision,patch);
    assert.equal(result.kind,'failed',JSON.stringify(result));
    assert.deepEqual(result.conflicts,[path,other]);
    await f.unchanged(revision,index);
    assert.equal(await readFile(join(f.root,path),'utf8'),testBase+appendTest('current'));
    assert.equal(await readFile(join(f.root,other),'utf8'),'current\n');
});

test('append-only rule refuses a test suffix if either version also edits the original tests',async t=>{
    const current=testBase.replace("test('existing',()=>{});","test('existing',()=>{console.log('changed');});")+appendTest('current');
    const incoming=testBase+appendTest('incoming');
    const f=await conflictingChange(t,'example.test.ts',testBase,current,incoming);
    assert.equal(f.result.kind,'failed',JSON.stringify(f.result));
    assert.deepEqual(f.result.conflicts,['example.test.ts']);
});

test('one incorporated interface region never hides another incompatible region in the same file',async t=>{
    const separator='\nexport const a=1;\nexport const b=2;\nexport const c=3;\nexport const d=4;\nexport const e=5;\n\n';
    const second="export interface Other {\n    value?: string;\n}\n";
    const base=interfaceBase+separator+second;
    const current=members(' report?: string;')+separator+second.replace('value?: string;','value?: string; current?: boolean;');
    const incoming=members(' report?: string; integration?: boolean;')+separator+second.replace('value?: string;','value?: string; incoming?: number;');
    const f=await conflictingChange(t,'declarations.ts',base,current,incoming);
    assert.equal(f.result.kind,'failed',JSON.stringify(f.result));
    assert.deepEqual(f.result.conflicts,['declarations.ts']);
});
