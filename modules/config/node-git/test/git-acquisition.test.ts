import {test,type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtemp,mkdir,readFile,readdir,rm,writeFile,realpath} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname,join,resolve} from 'node:path';
import {gitInputAt} from '../src/git-process';
import {nativeDeliveryAccess,gitProjectRoot,localGitChanges,localGitSnapshot,profileGitProcesses} from '../src/index';

const access=nativeDeliveryAccess(gitProjectRoot);
const git=(root:string,...args:string[])=>execFileSync('git',['-C',root,...args],{encoding:'utf8',windowsHide:true,stdio:['ignore','pipe','pipe']});
async function fixture(t:TestContext,name='repository £'){
    const dir=await mkdtemp(join(tmpdir(),'laoban git acquisition '));
    t.after(()=>rm(dir,{recursive:true,force:true}));
    const root=join(dir,name);await mkdir(root);
    git(root,'init','-q');git(root,'config','user.name','Fixture');git(root,'config','user.email','fixture@example.invalid');
    git(root,'config','commit.gpgsign','false');git(root,'config','core.autocrlf','false');
    await writeFile(join(root,'file.txt'),'before\n');
    git(root,'add','.');git(root,'commit','-qm','initial');
    return {dir,root};
}

test('Git stdin preserves raw bytes, and early child failure retains Git diagnostics',async t=>{
    const {root}=await fixture(t);
    const bytes=Buffer.alloc(128*1024);
    for(let i=0;i<bytes.length;i++)bytes[i]=i%256;
    await writeFile(join(root,'blob.dat'),bytes);
    assert.equal((await gitInputAt(root)(bytes,'hash-object','--stdin')).trim(),git(root,'hash-object','--no-filters','blob.dat').trim());
    await assert.rejects(gitInputAt(root)(Buffer.alloc(1024*1024),'not-a-real-git-command'),(error:unknown)=>{
        const failure=error as {code?:unknown;stderr?:unknown};
        return typeof failure.code==='number'&&typeof failure.stderr==='string'&&failure.stderr.includes('not-a-real-git-command');
    });
});

test('batched operation markers are checked in the correct linked worktree, with fresh reads and detached HEAD refusal',async t=>{
    const {dir,root}=await fixture(t);
    const worktree=join(dir,'linked tree £');
    git(root,'worktree','add','-q','-b','fixture-linked',worktree);
    const {gitDirectory}=await access.repository(worktree);
    await access.idle(worktree,gitDirectory);
    for(const marker of ['MERGE_HEAD','CHERRY_PICK_HEAD','REVERT_HEAD','rebase-merge','rebase-apply','sequencer']){
        const path=resolve(worktree,git(worktree,'rev-parse','--git-path',marker).trim());
        await writeFile(path,'fixture');
        await assert.rejects(access.idle(worktree,gitDirectory),new RegExp('Git operation in progress: '+marker));
        // The developer's ordinary worktree is not in this Git operation.
        await access.idle(root);
        await rm(path);
        await access.idle(worktree,gitDirectory);
    }
    git(worktree,'checkout','--detach','HEAD');
    await assert.rejects(access.idle(worktree,gitDirectory));
    // Newlines are legal in Unix paths but illegal in Windows filenames.
    // The absolute linked-worktree Git path makes batch output ambiguous;
    // prove that the individual-query fallback still finds the marker.
    if(process.platform!=='win32'){
        const unusual=await fixture(t,'repository\n£');
        const linked=join(unusual.dir,'linked');
        git(unusual.root,'worktree','add','-q','-b','fixture-newline',linked);
        const location=await access.repository(linked);
        assert.equal(location.gitDirectory,git(linked,'rev-parse','--absolute-git-dir').replace(/\r?\n$/,''));
        await access.idle(linked,location.gitDirectory);
        const marker=resolve(linked,git(linked,'rev-parse','--git-path','REVERT_HEAD').trim());
        await writeFile(marker,'fixture');
        await assert.rejects(access.idle(linked),/Git operation in progress: REVERT_HEAD/);
        await assert.rejects(access.idle(linked,location.gitDirectory),/Git operation in progress: REVERT_HEAD/);
        await rm(marker);
        await access.idle(linked);
    }
});

test('metadata replacement uses local worktree state and leaves no temporary directory',async t=>{
    const {dir,root}=await fixture(t);
    const worktree=join(dir,'metadata worktree');
    git(root,'worktree','add','-q','-b','fixture-metadata',worktree);
    const {gitDirectory}=await access.repository(worktree);
    const target=join(worktree,'.laoban','state','delivery.json');
    await access.writeReceipt(worktree,{version:1,body:'first'},gitDirectory);
    assert.deepEqual(await access.readReceipt(worktree,gitDirectory),{version:1,body:'first'});
    await access.writeReceipt(worktree,{version:1,body:'second £'},gitDirectory);
    assert.deepEqual(await access.readReceipt(worktree,gitDirectory),{version:1,body:'second £'});
    assert.deepEqual(JSON.parse(await readFile(target,'utf8')),{version:1,body:'second £'});
    assert.deepEqual((await readdir(dirname(target))).filter(name=>name.startsWith('laoban-metadata-')),[]);
    await access.clearReceipt(worktree,gitDirectory);
    assert.equal(await access.readReceipt(worktree,gitDirectory),undefined);
});

test('stdin commit and combined metadata acquisition preserve message bytes and exact ordered parents',async t=>{
    const {root}=await fixture(t);
    const first=git(root,'rev-parse','HEAD').trim();
    assert.deepEqual(await access.commitInfo(root,first),{tree:git(root,'rev-parse',first+'^{tree}').trim(),parents:[],message:git(root,'show','-s','--format=%B',first)});
    await writeFile(join(root,'file.txt'),'after\n');git(root,'add','file.txt');
    const message='Subject £ 雪\n\n  Indented body with trailing spaces  \n\nChange-Id: fixture\n';
    const second=await access.commit(root,message);
    assert.equal(git(root,'show','-s','--format=format:%B',second),message);
    assert.deepEqual(await access.commitInfo(root,second),{tree:git(root,'rev-parse',second+'^{tree}').trim(),parents:[first],message:git(root,'show','-s','--format=%B',second)});
    const snapshot=await localGitSnapshot(root);
    assert.deepEqual(snapshot,{kind:'repository',commitSha:second,commitMessage:message,dirty:false,changedFiles:[]});
    const tree=git(root,'rev-parse',second+'^{tree}').trim();
    const merge=git(root,'commit-tree',tree,'-p',first,'-p',second,'-m','Merge message').trim();
    assert.deepEqual(await access.commitInfo(root,merge),{tree,parents:[first,second],message:git(root,'show','-s','--format=%B',merge)});
    assert.deepEqual(await localGitSnapshot(root),snapshot);
    assert.deepEqual((await readdir(join(root,'.git'))).filter(name=>name.startsWith('laoban-patch-')),[]);
});

test('explicit missing parent remains conservative in shallow history, dirty shallow tree still reports paths',async t=>{
    const {dir,root}=await fixture(t);
    await writeFile(join(root,'file.txt'),'second\n');git(root,'add','.');git(root,'commit','-qm','second');
    const shallow=join(dir,'shallow');
    git(root,'clone','--depth=1','--no-local',root,shallow);
    assert.equal(git(shallow,'rev-parse','--is-shallow-repository').trim(),'true');
    assert.deepEqual(await localGitChanges(shallow),{kind:'all',reason:'Git baseline unavailable'});
    await writeFile(join(shallow,'file.txt'),'dirty\n');
    assert.deepEqual(await localGitChanges(shallow),{kind:'paths',baseline:'working-tree',paths:['file.txt']});
    const bare=join(dir,'bare');
    git(root,'clone','--bare',root,bare);
    assert.deepEqual(await localGitChanges(bare),{kind:'all',reason:'Not a Git working tree'});
});

test('one scoped Git location supplies fresh metadata, lock and commit evidence without further path probes',async t=>{
    const {dir,root}=await fixture(t);
    const separate=join(dir,'separate administrative directory');
    git(root,'init','--separate-git-dir',separate);
    const nested=join(root,'nested');await mkdir(nested);
    const revision=git(root,'rev-parse','HEAD').trim();
    const expectedTree=git(root,'rev-parse',revision+'^{tree}').trim();
    const previous=process.env.GIT_TRACE2_EVENT;
    await profileGitProcesses(async env=>{
        process.env.GIT_TRACE2_EVENT=env.GIT_TRACE2_EVENT;
        try{
            const location=await access.repository(nested);
            assert.equal(location.root,await realpath(root));
            assert.equal(await realpath(location.gitDirectory),await realpath(separate));
            const {gitDirectory}=location;
            await access.lock(root,async()=>{
                assert.ok((await readdir(join(root,'.laoban','state'))).includes('delivery.lock'));
                await access.idle(root,gitDirectory);
                await access.writeReceipt(root,{version:1},gitDirectory);
                assert.deepEqual(await access.readReceipt(root,gitDirectory),{version:1});
                await writeFile(join(root,'.laoban','state','delivery.json'),'{"version":2}');
                assert.deepEqual(await access.readReceipt(root,gitDirectory),{version:2});
                await access.clearReceipt(root,gitDirectory);
                assert.equal(await access.readReceipt(root,gitDirectory),undefined);
                await access.writePatchIds(root,{next:2},gitDirectory);
                assert.deepEqual(await access.readPatchIds(root,gitDirectory),{next:2});
                await access.writeThreads(root,{threads:[]},gitDirectory);
                assert.deepEqual(await access.readThreads(root,gitDirectory),{threads:[]});
                await access.recordCheck(root,revision,'pending',gitDirectory);
                await access.recordCheck(root,revision,'passed',gitDirectory);
                assert.equal(await access.verificationState(root,revision,gitDirectory),'passed');
                assert.equal((await access.commitInfo(root,revision)).tree,expectedTree);
            },gitDirectory);
            assert.ok(!(await readdir(join(root,'.laoban','state'))).includes('delivery.lock'));
            assert.ok(!(await readdir(separate)).some(name=>name.startsWith('laoban-')));
        }finally{
            if(previous===undefined)delete process.env.GIT_TRACE2_EVENT;else process.env.GIT_TRACE2_EVENT=previous;
        }
    },profile=>{
        assert.equal(profile.incomplete,0);
        assert.equal(profile.samples['git.rev-parse']?.length,1);
        assert.equal(profile.samples['git.show']?.length,1);
        assert.equal(profile.samples['git.symbolic-ref']?.length,1);
    });
});
