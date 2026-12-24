import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm,stat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
const preload=fileURLToPath(new URL('../../../scripts/register-workspace-sources.cjs',import.meta.url));
const {workspaces,workspaceSourceResolver}=require('../../../scripts/workspace-sources.cjs');
async function fixture(t){
    const root=await mkdtemp(join(tmpdir(),'laoban source workspace '));
    t.after(()=>rm(root,{recursive:true,force:true}));
    const write=async(file,text)=>{const dest=join(root,file);await mkdir(dirname(dest),{recursive:true});await writeFile(dest,text);};
    const pkg=(name)=>JSON.stringify({name,type:'commonjs',exports:{'.':{types:'./dist/index.d.ts',default:'./dist/index.js'},'./local':{default:'./dist/local.js'}}});
    await write('modules/utils/sample/package.json',pkg('laoban-fixture-sample'));
    await write('modules/utils/sample/src/index.ts',"export {message} from './local';");
    await write('modules/utils/sample/src/local.ts',"export const message:string='fresh';");
    await write('modules/cli/package.json',pkg('laoban-fixture-cli'));
    await write('modules/cli/src/index.ts',"import {message} from 'laoban-fixture-sample'; import {message as local} from 'laoban-fixture-sample/local'; console.log(JSON.stringify({message,local,args:process.argv.slice(2),cwd:process.cwd()}));process.exitCode=7;");
    const cli=join(root,'modules/cli/src/index.ts');
    const code="const [root,entry,...args]=process.argv.slice(1);require("+JSON.stringify(preload)+").registerWorkspaceSources(root);process.argv=[process.execPath,entry,...args];require(entry);";
    const run=(...args)=>spawnSync(process.execPath,['--require',preload,'-e',code,'--',root,cli,...args],{cwd:root,encoding:'utf8',timeout:20000});
    return {root,write,run};
}
test('COBOL-TS source discovery: nested packages, exported subpaths, generated package exclusion and duplicate rejection',async t=>{
    const {root,write}=await fixture(t);
    await write('modules/utils/sample/dist/package.json',JSON.stringify({name:'laoban-fixture-sample'}));
    await write('modules/utils/sample/node_modules/fake/package.json',JSON.stringify({name:'laoban-fixture-sample'}));
    const packages=[...workspaces(join(root,'modules'))],resolve=workspaceSourceResolver(packages);
    assert.equal(packages.length,2);
    assert.equal(resolve('laoban-fixture-sample'),join(root,'modules/utils/sample/src/index.ts'));
    assert.equal(resolve('laoban-fixture-sample/local'),join(root,'modules/utils/sample/src/local.ts'));
    assert.equal(resolve('node:fs'),undefined);
    assert.throws(()=>resolve('laoban-fixture-sample/private'),/not exported/);
    assert.throws(()=>workspaceSourceResolver([...packages,packages[0]]),/Duplicate workspace name/);
});
test('source execution without dist, fresh edits beat stale artifacts, no fallback on missing source, arguments and exit preserved',async t=>{
    const {root,write,run}=await fixture(t),args=['compile','--module','name with spaces','quote "inside"'];
    const dist=join(root,'modules/utils/sample/dist');
    await assert.rejects(stat(dist));
    const expect=(message)=>{
        const r=run(...args);assert.equal(r.status,7,r.stderr||r.error?.message);
        assert.equal(r.stderr,'');assert.deepEqual(JSON.parse(r.stdout),{message,local:message,args,cwd:root});
    };
    expect('fresh');await assert.rejects(stat(dist));
    await write('modules/utils/sample/dist/index.js',"exports.message='STALE';");
    await write('modules/utils/sample/dist/local.js',"exports.message='STALE';");
    await write('modules/utils/sample/src/local.ts',"export const message:string='changed';");
    expect('changed');
    await rm(join(root,'modules/utils/sample/src/local.ts'));
    const missing=run();assert.notEqual(missing.status,0);assert.notEqual(missing.status,7);
    assert.equal(missing.stdout,'');assert.match(missing.stderr,/source entry missing|Cannot find module/);
});
