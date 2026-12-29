import {test} from 'node:test';
import assert from 'node:assert/strict';
import type {CliTypeclass} from '@laoban/cli-transport';
import {runCommander} from '../src';

const definition={name:'example',description:'Example application'};
function register<C>(cli:CliTypeclass<C>,root:C){
    cli.option(root,'--global','Global option');
    const group=cli.command(root,'group');
    const inside=cli.command(group,'inside');
    const leaf=cli.command(inside,'leaf');
    cli.action(leaf,()=>{});
    cli.description(inside,'A nested group');
    cli.description(cli.command(group,'second'),'Second command');
    cli.description(cli.command(group,'unassigned'),'Additional command');
    cli.command(group,'hidden',[],true);
    cli.helpGroups(group,[{title:'Selected',commands:['second','inside','hidden','missing','second']}]);
    const executable=cli.command(root,'executable');
    cli.command(executable,'child');
    cli.action(executable,()=>{calls.push('executed');});
}
const calls:string[]=[];
async function run(args:readonly string[]){
    const out:string[]=[],err:string[]=[];
    const code=await runCommander(definition,register,args,{writeOut:text=>out.push(text),writeErr:text=>err.push(text)});
    return {code,stdout:out.join(''),stderr:err.join('')};
}

test('grouped help uses registered descriptions, hides hidden commands and retains unassigned commands',async()=>{
    const help=await run(['group']);
    assert.deepEqual(help,{code:0,stderr:'',stdout:[
        'Usage: example group <command> [options]',
        'Selected:\n  second      Second command\n  inside      A nested group',
        'Commands:\n  unassigned  Additional command',
        'Options:\n  --global    Global option\n  -h, --help  display help for command\n'
    ].join('\n\n')});
    assert.deepEqual(await run(['group','--help']),help);
    assert.deepEqual(await run(['help','group']),help);
    assert.deepEqual(await run(['--global','group']),help);
});

test('nested group help succeeds without intercepting invalid commands or executable groups',async()=>{
    const nested=await run(['group','inside']);
    assert.equal(nested.code,0);
    assert.equal(nested.stderr,'');
    assert.match(nested.stdout,/Usage: example group inside/);
    assert.deepEqual(await run(['group','inside','--help']),nested);
    const unknown=await run(['group','typo']);
    assert.equal(unknown.code,1);
    assert.equal(unknown.stdout,'');
    assert.match(unknown.stderr,/unknown command/);
    const option=await run(['group','--unknown']);
    assert.equal(option.code,1);
    assert.equal(option.stdout,'');
    assert.match(option.stderr,/unknown option/);
    assert.deepEqual(await run(['executable']),{code:0,stdout:'',stderr:''});
    assert.deepEqual(calls,['executed']);
});
