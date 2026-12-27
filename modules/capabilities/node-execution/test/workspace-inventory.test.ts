import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,rm,mkdir,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,delimiter,dirname} from 'node:path';
import {nativeWorkspaceSelectionDirectories,parseWorkspaceSelectionDirectories} from '../src/index';

test('workspace inventory normalises and deduplicates paths, rejecting uncertain inventory',()=>{
    const directory=join(tmpdir(),'laoban-native-inventory');
    const parse=(response:unknown)=>parseWorkspaceSelectionDirectories(directory,JSON.stringify(response));
    const member=join(directory,'modules','a');
    assert.deepEqual(parse([{path:directory},{path:join(directory,'modules','b')},{path:member},{path:directory}]),['.','modules/a','modules/b']);
    for(const invalid of [[],{},[{path:'relative'}],[{path:dirname(directory)}],[{name:'missing-path'}],[null],
        [{path:member},{path:directory+'-other'}],[{path:member},{path:123}],null])
        assert.equal(parse(invalid),undefined,JSON.stringify(invalid));
    assert.equal(parseWorkspaceSelectionDirectories(directory,'not JSON'),undefined);
});

test('native selection probe honours the workspace, fixed read-only command and error fallback',async t=>{
    const directory=await mkdtemp(join(tmpdir(),'laoban native inventory '));
    t.after(()=>rm(directory,{recursive:true,force:true}));
    const bin=join(directory,'bin');await mkdir(bin);
    const windows=process.platform==='win32',shim=join(bin,windows?'pnpm.cmd':'pnpm');
    const program=windows
        ?'@echo off\r\nif not "%*"=="-r list --depth -1 --json" exit /b 2\r\nif not "%COREPACK_ENABLE_NETWORK%"=="0" exit /b 3\r\nif not "%npm_config_offline%"=="true" exit /b 4\r\nif not "%COREPACK_ENABLE_AUTO_PIN%"=="0" exit /b 5\r\nif not "%COREPACK_ENABLE_PROJECT_SPEC%"=="0" exit /b 6\r\nif not "%npm_config_manage_package_manager_versions%"=="false" exit /b 7\r\nif not "%npm_config_package_manager_strict%"=="false" exit /b 8\r\necho accepted>probe.txt\r\ntype response.json\r\nif exist fail-probe exit /b 9\r\nexit /b 0\r\n'
        :'#!/bin/sh\n[ "$*" = "-r list --depth -1 --json" ] && [ "$COREPACK_ENABLE_NETWORK" = 0 ] && [ "$npm_config_offline" = true ] && [ "$COREPACK_ENABLE_AUTO_PIN" = 0 ] && [ "$COREPACK_ENABLE_PROJECT_SPEC" = 0 ] && [ "$npm_config_manage_package_manager_versions" = false ] && [ "$npm_config_package_manager_strict" = false ] || exit 2\necho accepted > probe.txt\ncat response.json || exit 3\n[ ! -f fail-probe ] || exit 9\n';
    await writeFile(shim,program,{mode:0o755});
    const contraryEnvironment:NodeJS.ProcessEnv={COREPACK_ENABLE_NETWORK:'1',COREPACK_ENABLE_AUTO_PIN:'1',COREPACK_ENABLE_PROJECT_SPEC:'1',
        npm_config_offline:'false',npm_config_manage_package_manager_versions:'true',npm_config_package_manager_strict:'true'};
    const environment={...process.env};
    // Windows environment names are case-insensitive. Test the probe's
    // explicit overrides without introducing duplicate case variants.
    const overrideKeys=new Set(Object.keys(contraryEnvironment).map(key=>key.toLowerCase()));
    for(const key of Object.keys(environment))if(overrideKeys.has(key.toLowerCase()))delete environment[key];
    Object.assign(environment,contraryEnvironment);
    const pathKey=Object.keys(environment).find(k=>k.toLowerCase()==='path')??'PATH';
    environment[pathKey]=bin+delimiter+(environment[pathKey]??'');
    const marker=join(directory,'probe.txt');
    assert.equal(await nativeWorkspaceSelectionDirectories(directory,environment),undefined);
    await assert.rejects(readFile(marker),{code:'ENOENT'});
    await writeFile(join(directory,'pnpm-workspace.yaml'),'packages:\n  - modules/*\n');
    await writeFile(join(directory,'response.json'),JSON.stringify([{path:directory},{path:join(directory,'modules','a')}]));
    const result=await nativeWorkspaceSelectionDirectories(directory,environment);
    assert.equal((await readFile(marker,'utf8').catch(()=>undefined))?.trim(),'accepted','pnpm shim did not accept the expected arguments and offline environment');
    assert.deepEqual(result,['.','modules/a'],'native pnpm inventory probe did not return the expected result');
    // A failed command must not be treated as authoritative even with valid stdout.
    await rm(marker);
    await writeFile(join(directory,'fail-probe'),'');
    assert.equal(await nativeWorkspaceSelectionDirectories(directory,environment),undefined);
    assert.equal((await readFile(marker,'utf8')).trim(),'accepted','failing probe must have reached the shim');
    assert.notEqual(process.env[pathKey],environment[pathKey],'test must not change process-global PATH');
});
