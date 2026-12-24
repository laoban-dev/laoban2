import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,stat,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,dirname} from 'node:path';
import {spawnSync} from 'node:child_process';

// Real project-reference compiler in a small disposable fixture, so these
// regression tests never corrupt the running monorepo's generated code.
const helper=new URL('../../../scripts/build-workspace.mjs',import.meta.url).href;
const launchCode=`import {runDevelopmentCli} from ${JSON.stringify(helper)}; const [root,...args]=process.argv.slice(1);process.exitCode=runDevelopmentCli(args,{root,cwd:root});`;
async function fixture(t){
    const root=await mkdtemp(join(tmpdir(),'laoban development launcher '));t.after(()=>rm(root,{recursive:true,force:true}));
    const write=async(file,text)=>{const path=join(root,file);await mkdir(dirname(path),{recursive:true});await writeFile(path,text);};
    await write('package.json',JSON.stringify({type:'module'}));
    await write('tsconfig.json',JSON.stringify({files:[],references:[{path:'modules/cli'}]}));
    await write('modules/cli/tsconfig.json',JSON.stringify({compilerOptions:{target:'ES2022',module:'NodeNext',composite:true,rootDir:'src',outDir:'dist',tsBuildInfoFile:'dist/.tsbuildinfo',types:[]},include:['src/**/*.ts']}));
    const source=(version,extra='')=>`declare const process:{argv:string[];cwd():string;exitCode:number};const version:string=${JSON.stringify(version)};${extra}console.log(JSON.stringify({version,args:process.argv.slice(2),cwd:process.cwd()}));process.exitCode=7;`;
    const packer="import {mkdir,writeFile,access} from 'node:fs/promises';await access('modules/cli/dist/index.js');await mkdir('modules/capabilities/init/dist/demos',{recursive:true});await writeFile('modules/capabilities/init/dist/demos/index.json','{}');if(!process.argv.includes('--quiet'))console.log('package noise');";
    await write('modules/capabilities/init/scripts/package-demos.mjs',packer);
    const update=(version,extra)=>write('modules/cli/src/index.ts',source(version,extra));
    await update('first');
    const run=(...args)=>spawnSync(process.execPath,['--input-type=module','-e',launchCode,'--',root,...args],{encoding:'utf8',timeout:30000});
    const compiled=join(root,'modules/cli/dist/index.js'),catalogue=join(root,'modules/capabilities/init/dist/demos/index.json');
    return {root,write,update,run,compiled,catalogue};
}
test('developer launcher bootstraps deleted dist, checks changed sources, recreates catalogue, preserves args and CLI exit status', {timeout:60000},async t=>{
    const {root,run,update,compiled,catalogue}=await fixture(t);
    await assert.rejects(stat(compiled));await assert.rejects(stat(catalogue));
    const args=['compile','--module','name with spaces','quote "inside"'];
    for(const version of ['first','second']){
        if(version==='second')await update(version);
        const result=run(...args);assert.equal(result.status,7,result.stderr||result.error?.message);
        assert.equal(result.stderr,'');assert.deepEqual(JSON.parse(result.stdout),{version,args,cwd:root});
        assert.equal(await readFile(catalogue,'utf8'),'{}');
    }
    // Unchanged incremental build leaves the compiled CLI untouched.
    const old=(await stat(compiled)).mtimeMs;
    const repeat=run(...args);assert.equal(repeat.status,7,repeat.stderr);
    assert.equal((await stat(compiled)).mtimeMs,old);
    await rm(dirname(compiled),{recursive:true});await rm(dirname(catalogue),{recursive:true});
    const restored=run(...args);assert.equal(restored.status,7,restored.stderr);
    assert.deepEqual(JSON.parse(restored.stdout),{version:'second',args,cwd:root});
    assert.equal(await readFile(catalogue,'utf8'),'{}');
});
test('developer launcher refuses to run stale CLI after compiler or asset packaging failure', {timeout:60000},async t=>{
    const {run,update,write,compiled}=await fixture(t);
    assert.equal(run().status,7);
    await update('bad','const broken:number="not numeric";');
    const failed=run();assert.notEqual(failed.status,0);assert.notEqual(failed.status,7);
    assert.equal(failed.stdout,'');assert.match(failed.stderr,/not assignable|TS2322/);
    assert.ok((await stat(compiled)).isFile()); // Stale output exists but was NOT executed.
    await update('fixed');
    await write('modules/capabilities/init/scripts/package-demos.mjs',"console.error('packaging failed');process.exitCode=17;");
    const packaging=run();assert.equal(packaging.status,17);assert.equal(packaging.stdout,'');assert.match(packaging.stderr,/packaging failed/);
});
