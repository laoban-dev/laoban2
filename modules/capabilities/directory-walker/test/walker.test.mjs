import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, mkdir, writeFile, rm, symlink} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join, dirname} from 'node:path';
import {execFileSync} from 'node:child_process';
const {allFiles, matchingFileName, matchingPattern, walkDirectory, directoryContentsForWalking, gitFilter, laobanFilter, emptyRules, observeDirectoryStrategy}=require('../src/index');

const {walkAllFiles, walkGitFiles, walkProjectFiles}=require('../src/local');

const contents = (files, directories = []) => ({files, directories});
const lookup = o => async p => {
    assert.ok(Object.hasOwn(o, p), 'unexpected access: ' + p);
    return o[p];
};
async function fixture(t, entries) {
    const root = await mkdtemp(join(tmpdir(), 'laoban-walker-'));
    t.after(() => rm(root, {recursive:true, force:true}));
    for (const [path, text] of Object.entries(entries)) {
        const file = join(root, ...path.split('/'));
        await mkdir(dirname(file), {recursive:true});
        await writeFile(file, text);
    }
    return root;
}
test('entry projection selects ordinary files and directories only', () => {
    assert.deepEqual(directoryContentsForWalking([{name:'.hidden',kind:'file'},{name:'src',kind:'directory'},{name:'linked',kind:'symlink'},{name:'alias',kind:'other'}]), contents(['.hidden'], ['src']));
});
test('custom rule state passes down independently to siblings', async () => {
    const tree = {'':contents(['root.txt'],['first','second']),first:contents(['1.txt'],['child']),'first/child':contents(['2.txt']),second:contents(['3.txt'])};
    const selected = await walkDirectory(lookup(tree), async (depth,_path,c) => ({keepFiles:depth===1?c.files:[],descendInto:c.directories,childRules:depth+1}), allFiles, 0);
    assert.deepEqual(selected,['first/1.txt','second/3.txt']);
});
test('nested Git rules scope to subtree; ignored directories pruned and selector only filters files', async () => {
    const tree = {'':contents(['.gitignore','package.yaml','root.log'],['a','b','node_modules','.git']),a:contents(['.gitignore','package.yaml','keep.log','secret.txt']),b:contents(['package.yaml','keep.log','secret.txt'])};
    const read = lookup({'.gitignore':'*.log\nnode_modules/\n','a/.gitignore':'!keep.log\nsecret.txt\n'});
    const select = selector => walkDirectory(lookup(tree),gitFilter(read),selector,emptyRules);
    assert.deepEqual((await select(allFiles)).sort(),['.gitignore','a/.gitignore','a/keep.log','a/package.yaml','b/package.yaml','b/secret.txt','package.yaml']);
    assert.deepEqual((await select(matchingFileName('package.yaml'))).sort(),['a/package.yaml','b/package.yaml','package.yaml']);
});
test('explicit project keep crosses ignored parent without leaking siblings or visiting unrelated ignored branch', async () => {
    const tree = {'':contents(['.gitignore','.laobanKeep','.laobanIgnore','draft.txt','ignored.txt'],['generated','unrelated','src']),generated:contents(['review.txt','private.txt']),src:contents(['Main.hs'])};
    const read = lookup({'.gitignore':'generated/\nunrelated/\nignored.txt\n','.laobanKeep':'/generated/review.txt\n/ignored.txt\n','.laobanIgnore':'draft.txt\n'});
    assert.deepEqual((await walkDirectory(lookup(tree),laobanFilter(read),allFiles,emptyRules)).sort(),['.gitignore','.laobanIgnore','.laobanKeep','generated/review.txt','ignored.txt','src/Main.hs']);
});
test('strategy observation receives actual decisions once, and never reads a pruned branch', async () => {
    const tree = {'':contents(['a','ignored'],['src','pruned']),src:contents(['b'])};
    const observations = [];
    const strategy = async (rules,_p,c) => ({keepFiles:c.files.filter(f=>f!=='ignored'),descendInto:c.directories.filter(d=>d!=='pruned'),childRules:rules});
    const observe = (p,c,d) => observations.push([p,c,d.keepFiles,d.descendInto]);
    assert.deepEqual(await walkDirectory(lookup(tree),observeDirectoryStrategy(observe,strategy),allFiles,0),['a','src/b']);
    assert.deepEqual(observations,[['',tree[''],['a'],['src']],['src',tree.src,['b'],[]]]);
});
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
    catch (e) { if (['EPERM','EACCES','ENOSYS'].includes(e.code)) return t.skip('Host does not permit links'); throw e; }
    assert.deepEqual(await walkAllFiles(allFiles,root),['src/a.txt']);
});
test('read failures propagate instead of silently dropping a directory or rule', async () => {
    await assert.rejects(walkDirectory(lookup({'':contents([],['gone'])}),gitFilter(lookup({})),allFiles,emptyRules),/unexpected access/);
    await assert.rejects(walkDirectory(lookup({'':contents(['.gitignore'])}),gitFilter(lookup({})),allFiles,emptyRules),/unexpected access/);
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
