import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,dirname} from 'node:path';
import type {ArchitectureReport,ArchitectureSources,LanguageAcquirer} from '@laoban/architecture';

const {runCli}=require('../test-support/cli-fixture.mjs') as {
    runCli:(root:string,args:string[],overrides:{
        architectureSources:ArchitectureSources;
        architectureLanguages:()=>ReadonlyMap<string,LanguageAcquirer>;
    })=>Promise<{status:number;stdout:string;stderr:string}>;
};

test('publication gate uses loaded module metadata and dependency scopes without language acquisition',async t=>{
    const root=await mkdtemp(join(tmpdir(),'laoban-publish-policy-'));
    t.after(()=>rm(root,{recursive:true,force:true}));
    const put=async(file:string,contents:unknown)=>{
        const path=join(root,file);
        await mkdir(dirname(path),{recursive:true});
        await writeFile(path,JSON.stringify(contents));
    };
    await put('.laoban/laoban.yaml',{name:'demo'});
    await put('.laoban/metrics.yaml',{architecture:{'publish-dependency':{enforcement:'gate'}}});
    await put('.laoban/components.yaml',{core:{dependsOn:[]}});
    await put('app/module.laoban.yaml',{name:'app',component:'core',language:'java',links:['library'],devLinks:['test-utils']});
    await put('library/module.laoban.yaml',{name:'library',component:'core',language:'typescript',publish:false});
    await put('test-utils/module.laoban.yaml',{name:'test-utils',component:'core',language:'custom',publish:false});
    const run=()=>runCli(root,['admin','architecture','--json'],{
        architectureSources:{list:async()=>assert.fail('Unexpected file listing'),read:async()=>assert.fail('Unexpected file read')},
        architectureLanguages:()=>assert.fail('Unexpected language adapter acquisition')
    });
    const failed=await run();
    assert.equal(failed.status,1,failed.stderr);
    const report=JSON.parse(failed.stdout) as ArchitectureReport;
    assert.deepEqual(report.violations,[{
        policy:'publish-dependency',code:'unpublished-dependency',
        message:'app is publishable but depends on non-publishable library (production)',
        module:'app',file:'app/module.laoban.yaml'
    }]);
    await put('library/module.laoban.yaml',{name:'library',component:'core',language:'typescript'});
    const passed=await run();
    assert.equal(passed.status,0,passed.stderr);
    assert.deepEqual((JSON.parse(passed.stdout) as ArchitectureReport).violations,[]);
});
