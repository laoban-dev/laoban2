import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,rm,mkdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,delimiter,dirname} from 'node:path';
import {spawnSync} from 'node:child_process';
import {nativeWorkspaceSelectionDirectories} from '../src/index';

test('native selection probe is optional, bounded to the fixed read-only command and rejects uncertain inventory',async t=>{
    const directory=await mkdtemp(join(tmpdir(),'laoban-native-inventory-'));
    t.after(()=>rm(directory,{recursive:true,force:true}));
    assert.equal(await nativeWorkspaceSelectionDirectories(directory),undefined);
    await writeFile(join(directory,'pnpm-workspace.yaml'),'packages:\n  - modules/*\n');
    const bin=join(directory,'bin');await mkdir(bin);
    const windows=process.platform==='win32',shim=join(bin,windows?'pnpm.cmd':'pnpm');
    const program=windows
        ?'@echo off\r\nif not "%*"=="-r list --depth -1 --json" exit /b 2\r\nif not "%COREPACK_ENABLE_NETWORK%"=="0" exit /b 3\r\nif not "%npm_config_offline%"=="true" exit /b 4\r\ntype response.json\r\n'
        :'#!/bin/sh\n[ "$*" = "-r list --depth -1 --json" ] && [ "$COREPACK_ENABLE_NETWORK" = 0 ] && [ "$npm_config_offline" = true ] || exit 2\ncat response.json\n';
    await writeFile(shim,program,{mode:0o755});
    const env={...process.env};
    const pathKey=Object.keys(env).find(k=>k.toLowerCase()==='path')??'PATH';
    env[pathKey]=bin+delimiter+(env[pathKey]??'');
    env.TS_NODE_PROJECT=join(__dirname,'../../../../tsconfig.json');
    const invoke=async(response:unknown,raw=false)=>{
        await writeFile(join(directory,'response.json'),raw?String(response):JSON.stringify(response));
        const code='require('+JSON.stringify(require.resolve('../src/index'))+').nativeWorkspaceSelectionDirectories(process.cwd()).then(v=>process.stdout.write(JSON.stringify(v??null)))';
        const r=spawnSync(process.execPath,['--conditions=development','--require',require.resolve('ts-node/register/transpile-only'),'-e',code],
            {cwd:directory,env,encoding:'utf8',timeout:20000});
        assert.equal(r.status,0,r.stderr);assert.equal(r.stderr,'');
        return JSON.parse(r.stdout);
    };
    assert.deepEqual(await invoke([{path:directory},{path:join(directory,'modules','b')},{path:join(directory,'modules','a')},{path:directory}]),['.','modules/a','modules/b']);
    for(const invalid of [[],{},[{path:'relative'}],[{path:dirname(directory)}],[{name:'missing-path'}],[null]])
        assert.equal(await invoke(invalid),null);
    assert.equal(await invoke('not JSON',true),null);
});
