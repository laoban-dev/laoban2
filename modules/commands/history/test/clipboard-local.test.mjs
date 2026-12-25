import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

const require=createRequire(import.meta.url);
const {localClipboardCommand,createLocalClipboard,runClipboardCommand}=require('../src/clipboard-local');

test('platform adapter selects native desktop utilities; log text is passed as input, not shell arguments',async()=>{
    const calls=[],text='日本語 🧪\r\n$() "quotes" & | ^ < >\n';
    const run=async(command,input)=>{calls.push({command,input});};
    for(const [platform,env,command] of [
        ['win32',{},'powershell.exe'],['darwin',{},'pbcopy'],
        ['linux',{WAYLAND_DISPLAY:'wayland-0',DISPLAY:':0'},'wl-copy'],['linux',{DISPLAY:':0'},'xclip']
    ]){
        await createLocalClipboard(platform,env,run)(text);
        assert.equal(calls.at(-1).command.command,command);
        assert.equal(calls.at(-1).input,text);
        assert.ok(calls.at(-1).command.args.every(arg=>!arg.includes(text)));
    }
    const powershell=localClipboardCommand('win32',{}).args.at(-1);
    assert.match(powershell,/UTF8Encoding/);assert.match(powershell,/Set-Clipboard.*ReadToEnd/);
    await assert.rejects(createLocalClipboard('linux',{},run)(text),/No desktop clipboard available/);
    await assert.rejects(createLocalClipboard('freebsd',{},run)(text),/not supported/);
    assert.equal(calls.length,4);
});

test('native helper transports UTF-8 bytes without shell expansion, and reports missing helpers and nonzero exits',async t=>{
    const dir=await mkdtemp(join(tmpdir(),'laoban-clipboard-'));t.after(()=>rm(dir,{recursive:true,force:true}));
    const path=join(dir,'clipboard text.txt'),text='日本語 🧪\r\n$() "quotes" & | ^ < >\n';
    const command=process.execPath;
    await runClipboardCommand({command,args:['-e','require("node:fs").writeFileSync(process.argv[1],require("node:fs").readFileSync(0))',path]},text);
    assert.deepEqual(await readFile(path),Buffer.from(text,'utf8'));
    await assert.rejects(runClipboardCommand({command,args:['-e','require("node:fs").readFileSync(0);process.exit(7)']},text),/code 7/);
    await assert.rejects(runClipboardCommand({command:join(dir,'no-such-helper'),args:[]},text),/ENOENT/);
});
