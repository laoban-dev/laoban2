import type {DirectoryContents, DirectoryStrategy, DirectoryDecision, FileSelector} from '../src/index';
import {allFiles, matchingFileName, matchingPattern, walkDirectory, directoryContentsForWalking, gitFilter, laobanFilter, emptyRules, observeDirectoryStrategy} from '../src/index';
import {test} from 'node:test';
import assert from 'node:assert/strict';

const contents = (files: string[], directories: string[] = []) => ({files, directories});
const lookup = <T>(o: Record<string, T>) => async (p: string): Promise<T> => {
    assert.ok(Object.hasOwn(o, p), 'unexpected access: ' + p);
    return o[p]!;
};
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
    const select = (selector: FileSelector) => walkDirectory(lookup(tree),gitFilter(read),selector,emptyRules);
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
    const observations: [string, DirectoryContents, readonly string[], readonly string[]][] = [];
    const strategy: DirectoryStrategy<number> = async (rules,_p,c) => ({keepFiles:c.files.filter(f=>f!=='ignored'),descendInto:c.directories.filter(d=>d!=='pruned'),childRules:rules});
    const observe = (p: string,c: DirectoryContents,d: DirectoryDecision<number>) => {observations.push([p,c,d.keepFiles,d.descendInto]);};
    assert.deepEqual(await walkDirectory(lookup(tree),observeDirectoryStrategy(observe,strategy),allFiles,0),['a','src/b']);
    assert.deepEqual(observations,[['',tree[''],['a'],['src']],['src',tree.src,['b'],[]]]);
});
test('read failures propagate instead of silently dropping a directory or rule', async () => {
    await assert.rejects(walkDirectory(lookup({'':contents([],['gone'])}),gitFilter(lookup<string>({})),allFiles,emptyRules),{message: "unexpected access: gone"});
    await assert.rejects(walkDirectory(lookup({'':contents(['.gitignore'])}),gitFilter(lookup<string>({})),allFiles,emptyRules),{message: "unexpected access: .gitignore"});
});

test('local durable Laoban state is never kept or descended into even with explicit keep rules',async()=>{
    const tree={'':contents(['.laobanKeep'],['.laoban','child']),
        '.laoban':contents(['laoban.yaml'],['state']),child:contents([],['.laoban']),
        'child/.laoban':contents(['laoban.yaml'],['state'])};
    const read=lookup({'.laobanKeep':'/.laoban/\n/child/.laoban/\n'});
    assert.deepEqual((await walkDirectory(lookup(tree),laobanFilter(read),allFiles,emptyRules)).sort(),
        ['.laoban/laoban.yaml','.laobanKeep','child/.laoban/laoban.yaml'].sort());
});
