import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Command, CommanderError } from 'commander';
const { composeCommands, invokeMemoryAction, memoryCommand, memoryCli }=require('@laoban/cli-transport');

const { commanderCli }=require('../src/index');

const nativeRoot = () => new Command().name('application').exitOverride().configureOutput({ writeOut: () => { }, writeErr: () => { } });
const run = (root, args) => root.parseAsync(args, { from: 'user' });
// Exactly the same contribution can be used by either instance.
function nameContribution(cli, record) {
    return (root) => {
        cli.option(root, '-d, --directory <path>', 'Project directory', { defaultValue: '.' });
        const names = cli.command(root, 'name');
        const put = cli.command(names, 'put', ['capture']);
        cli.description(put, 'Capture knowledge');
        cli.argument(put, '<name>');
        cli.argument(put, '<files...>');
        cli.option(put, '--message <message>', 'Commit message', { required: true });
        cli.option(put, '--no-global', 'Suppress global activity');
        cli.option(put, '--full', 'Full output');
        cli.action(put, async (args, options) => {
            await Promise.resolve();
            record({ args, options, directory: cli.options(root).directory });
        });
        return root;
    };
}
test('native and recording instances execute the same typed command contribution', async () => {
    const native = [], memory = [];
    const root = nameContribution(commanderCli, value => native.push(value))(nativeRoot());
    assert.deepEqual(native, []);
    await run(root, ['name', 'capture', 'local:config:x', 'a.yaml', 'b.yaml', '--message', 'commit', '--no-global', '--full', '-d', 'project']);
    const recording = nameContribution(memoryCli, value => memory.push(value))(memoryCommand('application', { directory: 'project' }));
    await invokeMemoryAction(recording.children[0].children[0], ['local:config:x', ['a.yaml', 'b.yaml']], { message: 'commit', global: false, full: true });
    assert.deepEqual(native, memory);
    assert.deepEqual(native, [{ args: ['local:config:x', ['a.yaml', 'b.yaml']], options: { message: 'commit', global: false, full: true }, directory: 'project' }]);
});
test('Commander enforces required options and positional arguments before calling the handler', async () => {
    const fail = () => { throw new Error('must not run'); };
    await assert.rejects(run(nameContribution(commanderCli, fail)(nativeRoot()), ['name', 'put', 'n', 'a']), (error) => error instanceof CommanderError && error.code === 'commander.missingMandatoryOptionValue');
    await assert.rejects(run(nameContribution(commanderCli, fail)(nativeRoot()), ['name', 'put', 'n', '--message', 'commit']), (error) => error instanceof CommanderError && error.code === 'commander.missingArgument');
});
test('optional positionals, defaults and variadic options retain native parsing semantics', async () => {
    function make(record) {
        const root = nativeRoot();
        const serve = commanderCli.command(root, 'serve', ['server', 'gui']);
        commanderCli.argument(serve, '[mode]', 'Mode', 'all');
        commanderCli.option(serve, '--nouns <nouns...>', 'Nouns', { defaultValue: [] });
        commanderCli.option(serve, '--no-open', 'Do not open');
        commanderCli.action(serve, (args, opts) => record({ args, opts }));
        return root;
    }
    const calls = [];
    await run(make(v => calls.push(v)), ['gui']);
    await run(make(v => calls.push(v)), ['server', 'api', '--nouns', 'input', 'output', '--no-open']);
    assert.deepEqual(calls, [{ args: ['all'], opts: { nouns: [], open: true } }, { args: ['api'], opts: { nouns: ['input', 'output'], open: false } }]);
});
test('zero positionals and rejected async actions are forwarded correctly', async () => {
    const root = nativeRoot(), error = new Error('application failed');
    const init = commanderCli.command(root, 'init');
    commanderCli.option(init, '--force');
    commanderCli.action(init, async (args, flags) => {
        assert.deepEqual(args, []);
        assert.equal(flags.force, true);
        throw error;
    });
    await assert.rejects(run(root, ['init', '--force']), failure => failure === error);
});
test('native contributions compose in order and reject duplicate names and aliases', () => {
    const root = nativeRoot();
    composeCommands(r => { commanderCli.command(r, 'names', ['name']); return r; }, r => { commanderCli.command(r, 'graphs'); return r; })(root);
    assert.deepEqual(root.commands.map(command => command.name()), ['names', 'graphs']);
    assert.throws(() => commanderCli.command(root, 'name'), /Duplicate command name or alias/);
    assert.throws(() => commanderCli.command(root, 'other', ['graphs']), /Duplicate command name or alias/);
    assert.deepEqual(root.commands.map(command => command.name()), ['names', 'graphs']);
});
test('collects repeated single-value options, preserves help and rejects excess arguments', async () => {
    const seen = [];
    const make = () => {
        const root = nativeRoot();
        const build = commanderCli.command(root, 'build');
        commanderCli.option(build, '--with <file>', 'Additional graph', { repeatable: true, defaultValue: [] });
        commanderCli.helpAfter(build, '\nExamples: build --with a.yaml\n');
        commanderCli.rejectExcessArguments(build);
        commanderCli.action(build, (_args, options) => { seen.push(options.with); });
        return root;
    };
    await run(make(), ['build', '--with', 'a.yaml', '--with', 'b.yaml']);
    await run(make(), ['build']);
    assert.deepEqual(seen, [['a.yaml', 'b.yaml'], []]);
    await assert.rejects(run(make(), ['build', 'unexpected']), (error) => error instanceof CommanderError && error.code === 'commander.excessArguments');
    const help = [], root = make();
    root.commands[0].configureOutput({ writeOut: text => help.push(text), writeErr: () => { } });
    await assert.rejects(run(root, ['build', '--help']), (error) => error instanceof CommanderError && error.code === 'commander.helpDisplayed');
    assert.ok(help.join('').includes('Examples: build --with a.yaml'));
});
test('repeatable options accept an omitted description for optional and required registration', async () => {
    for (const required of [false, true]) {
        const root = nativeRoot();
        commanderCli.option(root, '--with <file>', undefined, { repeatable: true, required });
        await run(root, ['--with', 'a.yaml', '--with', 'b.yaml']);
        assert.deepEqual(commanderCli.options(root), { with: ['a.yaml', 'b.yaml'] });
    }
});
