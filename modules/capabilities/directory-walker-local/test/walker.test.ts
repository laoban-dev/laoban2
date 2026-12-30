import type {TestContext} from 'node:test';
import {allFiles, matchingFileName, matchingPattern} from '@laoban/directory-walker';
import {createLocalWalker} from '../src';
import {readLocalDirectoryEntries,readLocalTextFile} from '@laoban/filesystem-local';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, mkdir, writeFile, rm, symlink} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join, dirname} from 'node:path';
import {execFileSync} from 'node:child_process';



const {walkAllFiles,walkGitFiles,walkProjectFiles}=createLocalWalker(readLocalDirectoryEntries,readLocalTextFile);

async function fixture(t: TestContext, entries: Record<string, string>) {
    const root = await mkdtemp(join(tmpdir(), 'laoban-walker-'));
    t.after(() => rm(root, {recursive:true, force:true}));
    for (const [path, text] of Object.entries(entries)) {
        const file = join(root, ...path.split('/'));
        await mkdir(dirname(file), {recursive:true});
        await writeFile(file, text);
    }
    return root;
}
test('native walkers and portable paths', async t => {
    const root = await fixture(t,{'.gitignore':'ignored.txt\n','.laobanKeep':'ignored.txt\n','.laobanIgnore':'draft.txt\n','ignored.txt':'','draft.txt':'','package.yaml':'','modules/a/package.yaml':'','modules/a/Main.hs':'','node_modules/dependency/package.yaml':'','.git/config':''});
    assert.deepEqual((await walkAllFiles(matchingFileName('package.yaml'),root)).sort(),['modules/a/package.yaml','node_modules/dependency/package.yaml','package.yaml']);
    const git = await walkGitFiles(allFiles,root), project = await walkProjectFiles(allFiles,root);
    assert.ok(!git.includes('ignored.txt')&&!git.includes('.git/config'));
    assert.ok(project.includes('ignored.txt')&&!project.includes('draft.txt'));
    assert.deepEqual((await walkProjectFiles(matchingFileName('package.yaml'),root)).sort(),['modules/a/package.yaml','package.yaml']);
    assert.deepEqual(await walkProjectFiles(matchingPattern('**/*.hs'),root),['modules/a/Main.hs']);
});
test('nested keeps and ignores: source precedence, directory inheritance and last match', async t => {
    const root = await fixture(t,{
        '.gitignore':'blocked/\n*.log\n',
        '.laobanIgnore':'*.txt\n!allowed.txt\n',
        '.laobanKeep':'/blocked/\n!/blocked/private/\n/blocked/private/keep.txt\n',
        'blocked/.laobanKeep':'!drop.txt\n',
        'blocked/a.log':'','blocked/drop.txt':'','blocked/private/keep.txt':'','blocked/private/no.txt':'',
        'other/allowed.txt':'','other/no.txt':'','other/.gitkeep':''
    });
    const selection = await walkProjectFiles(allFiles,root);
    for (const p of ['blocked/a.log','blocked/private/keep.txt','other/allowed.txt','other/.gitkeep']) assert.ok(selection.includes(p),p);
    for (const p of ['blocked/drop.txt','blocked/private/no.txt','other/no.txt']) assert.ok(!selection.includes(p),p);
});
test('Git cannot unignore a file in ignored parent; .gitkeep is only a marker', async t => {
    const root = await fixture(t,{'.gitignore':'cache/\n!cache/.gitkeep\n*.log\n','cache/.gitkeep':'','cache/.laobanKeep':'*','empty/.gitkeep':'','empty/a.log':''});
    const git = await walkGitFiles(allFiles,root), project = await walkProjectFiles(allFiles,root);
    assert.deepEqual(git,['.gitignore','empty/.gitkeep']);
    assert.deepEqual(project,git);
});
test('Git-only selection agrees with real Git no-index for representative nested patterns', async t => {
    const root = await fixture(t,{
        '.gitignore':'*.log\n!keep.log\n/secret\ncache/\n!cache/keep.txt\nfoo/**\n!foo/keep.txt\n**/out/*.tmp\n[[:digit:]].txt\n\\#literal\n',
        'keep.log':'','a.log':'','secret':'','sub/secret':'','cache/keep.txt':'','foo/keep.txt':'','foo/no.txt':'',
        'sub/.gitignore':'!nested.log\n/local.txt\n','sub/nested.log':'','sub/local.txt':'','sub/deeper/local.txt':'','sub/a.log':'',
        'out/a.tmp':'','deep/out/a.tmp':'','deep/out/b.txt':'','1.txt':'','#literal':'','empty/.gitkeep':''
    });
    execFileSync('git',['init','-q',root]);
    // ls-files --others --exclude-standard observes Git's actual directory pruning.
    const expected = execFileSync('git',['-C',root,'-c','core.excludesFile=.git/info/exclude','-c','core.ignoreCase=false','ls-files','--others','--exclude-standard','-z'],{encoding:'utf8'}).split('\0').filter(Boolean).sort();
    assert.deepEqual((await walkGitFiles(allFiles,root)).sort(),expected);
});
test('symlinks are not traversed by the walker', async t => {
    const root = await fixture(t,{'src/a.txt':''});
    try { await symlink(join(root,'src'),join(root,'alias'),'junction'); }
    catch (e) { if (e instanceof Error && 'code' in e && typeof e.code === 'string' && ['EPERM','EACCES','ENOSYS'].includes(e.code)) return t.skip('Host does not permit links'); throw e; }
    assert.deepEqual(await walkAllFiles(allFiles,root),['src/a.txt']);
});
test('project negation reaches ignored parent; explicit keep wins over nested ignore', async t => {
    const root = await fixture(t,{
        '.gitignore':'out/\n',
        '.laobanIgnore':'!/out/only.txt\n',
        '.laobanKeep':'/out/kept.txt\n/.git/\n',
        'out/.laobanIgnore':'kept.txt\n',
        'out/kept.txt':'','out/only.txt':'','out/private.txt':'','.git/config':''
    });
    const selected = await walkProjectFiles(allFiles,root);
    assert.ok(selected.includes('out/only.txt'));
    assert.ok(selected.includes('out/kept.txt'));
    assert.ok(!selected.includes('out/private.txt'));
    assert.ok(!selected.some(p=>p.startsWith('.git/')));
});
test('default excludes are overridable without leaking other files; keep paths are root-relative', async t => {
    const root = await fixture(t,{
        '.laobanKeep':'/.laoban/laoban.yaml\n/fixtures/input.zip\n',
        '.gitignore':'*.zip\n',
        '.laoban/laoban.yaml':'','.laoban/config.yaml':'','.laoban/sessions/1.log':'',
        'fixtures/input.zip':'','fixtures/out.zip':'','node_modules/dep/index.js':''
    });
    assert.deepEqual((await walkProjectFiles(allFiles,root)).sort(),['.gitignore','.laoban/laoban.yaml','.laobanKeep','fixtures/input.zip'].sort());
});

test('local walker uses the supplied reader ports for walking and filtering',async t=>{
    const root=await fixture(t,{}), reads: string[]=[];
    const walk=createLocalWalker(async path=>{
        reads.push(path);
        return [{name:'.gitignore',kind:'file'},{name:'kept.txt',kind:'file'},{name:'ignored.txt',kind:'file'}];
    },async path=>{
        assert.equal(path,join(reads[0]!,'.gitignore'));
        return 'ignored.txt\n';
    });
    assert.deepEqual(await walk.walkGitFiles(allFiles,root),['.gitignore','kept.txt']);
    assert.equal(reads.length,1);
});


test('authored Laoban configuration is included by default, without exposing local operational data',async t=>{
    const authored=['.laoban/laoban.yaml','.laoban/init.yaml','.laoban/version.yaml',
        '.laoban/AI_DELIVERY.md','.laoban/bundles/common.yaml','.laoban/templates/root/template.yaml',
        '.laoban/reporters/test.mjs','.laoban/tools/script.ts','nested/.laoban/laoban.yaml'];
    const operational=['.laoban/config.yaml','.laoban/workers/worker.json','.laoban/sessions/log.txt',
        '.laoban/status/status.json','.laoban/profile/profile.json','.laoban/results/report.json',
        '.laoban/cache/data.json','.laoban/state/threads.json','.laoban/quality/data.json',
        '.laoban/.history.lock','.laoban/metrics-result.json','.laoban/handover/FOR_AI.md','nested/.laoban/config.yaml'];
    const root=await fixture(t,{...Object.fromEntries([...authored,...operational].map(path=>[path,''])),
        '.gitignore':'/.laoban/tools/secret.txt\n','.laoban/tools/secret.txt':'private',
        '.laobanIgnore':'/.laoban/ignored.yaml\n','.laoban/ignored.yaml':'private'});
    assert.deepEqual((await walkProjectFiles(allFiles,root)).sort(),[...authored,'.gitignore','.laobanIgnore'].sort());
});
