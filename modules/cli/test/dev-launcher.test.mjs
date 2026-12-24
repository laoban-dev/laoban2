import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm,stat,symlink} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,dirname} from 'node:path';
import {spawnSync} from 'node:child_process';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
const tsNode=require.resolve('ts-node/dist/bin.js');

async function fixture(t){
    const root=await mkdtemp(join(tmpdir(),'laoban source workspace '));
    t.after(()=>rm(root,{recursive:true,force:true}));
    const write=async(file,text)=>{const dest=join(root,file);await mkdir(dirname(dest),{recursive:true});await writeFile(dest,text);};
    const sample=join(root,'modules/utils/sample');
    const entry=(name)=>({development:'./src/'+name+'.ts',types:'./dist/'+name+'.d.ts',default:'./dist/'+name+'.js'});
    await write('modules/utils/sample/package.json',JSON.stringify({name:'@laoban/fixture-sample',type:'commonjs',exports:{'.':entry('index'),'./local':entry('local')}}));
    await write('modules/utils/sample/src/index.ts',"export {message} from './local';");
    await write('modules/utils/sample/src/local.ts',"export const message:string='fresh';");
    await write('modules/cli/package.json',JSON.stringify({name:'@laoban/fixture-cli',type:'commonjs'}));
    await write('modules/cli/src/index.ts',"import {message} from '@laoban/fixture-sample'; import {message as local} from '@laoban/fixture-sample/local'; console.log(JSON.stringify({message,local,args:process.argv.slice(2),cwd:process.cwd()}));process.exitCode=7;");
    await write('tsconfig.json',JSON.stringify({compilerOptions:{target:'ES2022',module:'NodeNext',moduleResolution:'NodeNext',esModuleInterop:true}}));
    // Reproduce the real workspace package link. Junctions work without
    // symlink privileges on Windows; Node resolves the package normally.
    await mkdir(join(root,'node_modules','@laoban'),{recursive:true});
    await symlink(sample,join(root,'node_modules/@laoban/fixture-sample'),'junction');
    const cli=join(root,'modules/cli/src/index.ts');
    const run=(...args)=>spawnSync(process.execPath,['--conditions=development',tsNode,'--transpile-only','--project',join(root,'tsconfig.json'),cli,...args],{cwd:root,encoding:'utf8',timeout:20000});
    const compiled=(...requests)=>spawnSync(process.execPath,['-e',`console.log(JSON.stringify(process.argv.slice(1).map(name=>require(name).message)))`,'--',...requests],{cwd:root,encoding:'utf8',timeout:20000});
    return {root,write,run,compiled};
}

test('conditional exports run source without dist, honour edits, ignore stale output and preserve arguments and exit status',async t=>{
    const {root,write,run,compiled}=await fixture(t),args=['compile','--module','name with spaces','quote "inside"'];
    const dist=join(root,'modules/utils/sample/dist');
    await assert.rejects(stat(dist));
    const expect=(message)=>{
        const r=run(...args);assert.equal(r.status,7,r.stderr||r.error?.message);
        assert.equal(r.stderr,'');assert.deepEqual(JSON.parse(r.stdout),{message,local:message,args,cwd:root});
    };
    expect('fresh');await assert.rejects(stat(dist));
    await write('modules/utils/sample/dist/index.js',"exports.message='COMPILED';");
    await write('modules/utils/sample/dist/local.js',"exports.message='COMPILED';");
    await write('modules/utils/sample/src/local.ts',"export const message:string='changed';");
    expect('changed');

    // Without the development condition, normal Node uses the release exports.
    const released=compiled('@laoban/fixture-sample','@laoban/fixture-sample/local');
    assert.equal(released.status,0,released.stderr);
    assert.deepEqual(JSON.parse(released.stdout),['COMPILED','COMPILED']);

    // An unexported path is still private, and missing source must fail rather
    // than silently picking the stale compiled file.
    const privateEntry=compiled('@laoban/fixture-sample/private');
    assert.notEqual(privateEntry.status,0);
    assert.match(privateEntry.stderr,/ERR_PACKAGE_PATH_NOT_EXPORTED/);
    await rm(join(root,'modules/utils/sample/src/local.ts'));
    const missing=run();assert.notEqual(missing.status,0);assert.notEqual(missing.status,7);
    assert.equal(missing.stdout,'');assert.match(missing.stderr,/Cannot find module/);
});
