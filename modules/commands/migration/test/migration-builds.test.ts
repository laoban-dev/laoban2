import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtemp,writeFile,readFile,rm,access} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {reportedBuild,defaultMigratedBuild} from '../src/migration-builds';
test('only known compiler commands are decorated; custom scripts and their shell semantics stay unchanged',()=>{
    for(const script of ['custom build','tsc --noEmit && custom','echo tsc --noEmit','tsc --noEmit > custom.txt'])
        assert.equal(reportedBuild(script),script);
    assert.equal(reportedBuild('tsc'),'tsc --pretty false --diagnostics > tsc-results.txt 2>&1');
    assert.equal(defaultMigratedBuild({},false),'tsc -p tsconfig.json --pretty false --diagnostics > tsc-results.txt 2>&1');
    assert.equal(defaultMigratedBuild({},true),reportedBuild('tsc --noEmit'));
});
test('compiler reports preserve failing exit status and prevent a later bundling stage',async t=>{
    const root=await mkdtemp(join(tmpdir(),'laoban-migrated-build-'));t.after(()=>rm(root,{recursive:true,force:true}));
    await writeFile(join(root,'tsconfig.json'),JSON.stringify({compilerOptions:{types:[],skipLibCheck:true},files:['index.ts']}));
    await writeFile(join(root,'bundle.cjs'),"require('node:fs').writeFileSync('bundled','yes')");
    const command=reportedBuild('tsc --noEmit && vite build')
        .replace(/^tsc /,()=>'"'+process.execPath+'" "'+require.resolve('typescript/bin/tsc')+'" ')
        .replace('vite build',()=>'"'+process.execPath+'" bundle.cjs');
    const run=()=>spawnSync(command,{cwd:root,shell:true,encoding:'utf8'});
    await writeFile(join(root,'index.ts'),'const n: number = "wrong";');
    const failed=run();assert.notEqual(failed.status,0,failed.stderr);
    assert.match(await readFile(join(root,'tsc-results.txt'),'utf8'),/error TS2322:/);
    await assert.rejects(access(join(root,'bundled')));
    await writeFile(join(root,'index.ts'),'const n: number = 42;');
    const passed=run();assert.equal(passed.status,0,passed.stderr);
    const report=await readFile(join(root,'tsc-results.txt'),'utf8');assert.match(report,/Files:/);assert.doesNotMatch(report,/error TS/);
    assert.equal(await readFile(join(root,'bundled'),'utf8'),'yes');
});
