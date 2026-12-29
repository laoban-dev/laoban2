import type {CliTypeclass, MemoryCommand, CliArgumentValue} from '../src/index';
import { composeCommands } from '../src/index';
import { memoryCli, memoryCommand, invokeMemoryAction } from '../src/index';
import {registerCommand} from '../src/index';
import { test } from 'node:test';
import assert from 'node:assert/strict';


const group = (cli: CliTypeclass<MemoryCommand>, name: string) => (root: MemoryCommand) => {
    cli.description(cli.command(root, name), `Inspect ${name}`);
    return root;
};
test('ordered composition is associative and has an empty identity', () => {
    const a = group(memoryCli, 'names'), b = group(memoryCli, 'graphs'), c = group(memoryCli, 'extraction');
    const root = memoryCommand('application');
    assert.equal(composeCommands<MemoryCommand>()(root), root);
    const left = composeCommands(composeCommands(a, b), c)(memoryCommand('application'));
    const right = composeCommands(a, composeCommands(b, c))(memoryCommand('application'));
    assert.deepEqual(left, right);
    assert.deepEqual(left.children.map(c => c.name), ['names', 'graphs', 'extraction']);
});
test('composition rejects root replacement and stops on failure', () => {
    const first = memoryCommand('first'), second = memoryCommand('second');
    let called = false;
    const replace = composeCommands(() => second, root => { called = true; return root; });
    assert.throws(() => replace(first), {message: "CLI contribution must preserve root identity"});
    assert.equal(called, false);
    const failure = new Error('registration failed');
    assert.throws(() => composeCommands<MemoryCommand>(() => { throw failure; }, () => { throw new Error('must not run'); })(first), error => error === failure);
});
test('records nested definitions and invokes typed actions without parsing or a native command', async () => {
    const root = memoryCommand('application', { directory: 'project' });
    const calls: {name: CliArgumentValue; files: CliArgumentValue; options: object; project: string}[] = [];
    const names = memoryCli.command(root, 'name');
    const put = memoryCli.command(names, 'put', ['capture']);
    memoryCli.description(put, 'Capture knowledge');
    memoryCli.argument(put, '<name>');
    memoryCli.argument(put, '<files...>');
    memoryCli.option(put, '--message <message>', 'Commit message', { required: true });
    const defaults = ['input'];
    memoryCli.option(put, '--nouns <nouns...>', 'Nouns', { defaultValue: defaults });
    defaults.push('not shared');
    memoryCli.action(put, async ([name, files], options) => {
        calls.push({ name, files, options, project: memoryCli.options<{directory: string}>(root).directory });
    });
    assert.deepEqual(calls, []);
    assert.equal(put.description, 'Capture knowledge');
    assert.deepEqual(put.aliases, ['capture']);
    assert.deepEqual(put.arguments.map(a => a.syntax), ['<name>', '<files...>']);
    assert.equal(put.options[0]!.settings.required, true);
    assert.deepEqual(put.options[1]!.settings.defaultValue, ['input']);
    await invokeMemoryAction(put, ['local:config:x', ['one.yaml', 'two.yaml']], { message: 'Establish' });
    assert.deepEqual(calls, [{ name: 'local:config:x', files: ['one.yaml', 'two.yaml'], options: { message: 'Establish' }, project: 'project' }]);
});
test('rejects duplicate sibling names and aliases before changing the tree', () => {
    const root = memoryCommand('application');
    const first = memoryCli.command(root, 'name', ['names']);
    assert.throws(() => memoryCli.command(root, 'names'), {message: "Duplicate command name or alias: names"});
    assert.throws(() => memoryCli.command(root, 'other', ['name']), {message: "Duplicate command name or alias: name"});
    assert.throws(() => memoryCli.command(root, 'other', ['other']), {message: "Duplicate command name or alias: other"});
    assert.throws(() => memoryCli.command(root, 'put <name>'), {message: "Invalid command name: put <name>; register positional arguments separately"});
    assert.deepEqual(root.children, [first]);
    assert.equal(memoryCli.command(first, 'name').name, 'name'); // distinct parent
});
test('missing and rejected actions fail rather than being silently skipped', async () => {
    const root = memoryCommand('application');
    await assert.rejects(invokeMemoryAction(root), {message: "No action registered for application"});
    const error = new Error('application failed');
    memoryCli.action(root, async () => { throw error; });
    await assert.rejects(invokeMemoryAction(root), failure => failure === error);
});
test('records help, strict argument policy and repeatable option definitions', () => {
    const root = memoryCommand('application');
    const build = memoryCli.command(root, 'build');
    const groups=[{title:'Work',commands:['build']}];
    assert.equal(memoryCli.helpGroups(root,groups),root);
    assert.deepEqual(root.helpGroups,groups);
    memoryCli.helpAfter(build, 'Example: build --with a.yaml');
    memoryCli.rejectExcessArguments(build);
    memoryCli.option(build, '--with <file>', 'Extra graph', { repeatable: true, defaultValue: [] });
    assert.deepEqual(build.helpAfter, ['Example: build --with a.yaml']);
    assert.equal(build.rejectExcess, true);
    assert.equal(build.options[0]!.settings.repeatable, true);
    assert.deepEqual(build.options[0]!.settings.defaultValue, []);
});

test('declarative registration preserves the entire definition and the real action',async()=>{

    const root=memoryCommand('app'), calls: [readonly CliArgumentValue[], object][]=[];
    const child=registerCommand(memoryCli,root,{
        name:'build',aliases:['b'],description:'Build things',arguments:[{syntax:'<name>'}],
        options:[{flags:'--with <file>',settings:{repeatable:true}}],helpAfter:'Example: build x',
        action:async(args,opts)=>{calls.push([args,opts]);}
    });
    assert.equal(root.children[0],child);assert.equal(child.rejectExcess,true);assert.deepEqual(child.aliases,['b']);
    assert.equal(child.description,'Build things');assert.deepEqual(child.arguments,[{syntax:'<name>'}]);
    assert.deepEqual(child.helpAfter,['Example: build x']);
    await invokeMemoryAction(child,['x'],{with:['a']});assert.deepEqual(calls,[[['x'],{with:['a']}]]);
});
