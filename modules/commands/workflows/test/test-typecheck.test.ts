import assert from 'node:assert/strict';
import {mkdir, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {test} from 'node:test';
const {runCli}=require('../test-support/cli-fixture.mjs') as {runCli:(cwd:string,args:readonly string[])=>Promise<{status:number;stdout:string;stderr:string}>};

test('check opts into one workspace test type check between compilation and tests', async t => {
    const repository = resolve(__dirname, '../../../..');
    const root = await mkdtemp(join(tmpdir(), 'laoban-test-typecheck-'));
    t.after(() => rm(root, {recursive: true, force: true}));
    await mkdir(join(root, '.laoban', 'bundles'), {recursive: true});
    await writeFile(join(root, '.laoban', 'bundles', 'common.yaml'),
        await readFile(join(repository, '.laoban', 'bundles', 'common.yaml')));
    for (const name of ['a', 'b']) {
        await mkdir(join(root, name));
        await writeFile(join(root, name, 'module.laoban.yaml'), 'name: '+name+'\nlanguage: typescript\n');
    }
    const settings = 'name: demo\nparents: [bundles/common]\nscripts:\n  compile:\n    script: global:echo compile\n  test:\n    script: global:echo test\n';
    const config = join(root, '.laoban', 'laoban.yaml');
    const plan = async () => {
        const result = await runCli(repository,['check','--directory',root,'--all','--dry-run']);
        assert.equal(result.status, 0, result.stderr);
        return result.stdout.trim().split(/\r?\n/);
    };
    await writeFile(config, settings);
    assert.deepEqual(await plan(), [
        '.> echo compile',
        '.> echo test',
        '.> pnpm laoban admin metrics --script test --session current'
    ]);
    await writeFile(config, settings+'variables:\n  testTypecheckCommand: echo typecheck\n');
    assert.deepEqual(await plan(), [
        '.> echo compile',
        '.> echo typecheck',
        '.> echo test',
        '.> pnpm laoban admin metrics --script test --session current'
    ]);
});
