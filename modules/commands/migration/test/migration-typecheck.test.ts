import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';

const {runCli}=require('../test-support/cli-fixture.mjs') as {
    runCli:(root:string,args:string[])=>Promise<{status:number;stdout:string;stderr:string}>;
};
interface PlanNode {
    readonly id:string;
    readonly path:readonly {script:string}[];
    readonly target:{scope:string;module:string|null};
    readonly singleton:boolean;
    readonly action:{command:string;status:boolean};
}
interface Plan {
    readonly nodes:readonly PlanNode[];
    readonly edges:readonly {from:string;to:string}[];
}
function dependsOn(plan:Plan,from:string,to:string,seen=new Set<string>()):boolean{
    if(from===to)return true;
    if(seen.has(from))return false;
    seen.add(from);
    return plan.edges.some(e=>e.from===from&&dependsOn(plan,e.to,to,seen));
}

for(const runner of ['node','jest']){
    test('migrated '+runner+' workflows resolve optional test typechecking and order it once before tests',async t=>{
        const root=await mkdtemp(join(tmpdir(),'laoban-migration-typecheck-'));
        t.after(()=>rm(root,{recursive:true,force:true}));
        const put=async(path:string,data:string|object)=>{
            const dest=join(root,path);
            await mkdir(dirname(dest),{recursive:true});
            await writeFile(dest,typeof data==='string'?data:JSON.stringify(data));
        };
        const run=async(...args:string[])=>{
            const result=await runCli(root,args);
            assert.equal(result.status,0,result.stderr);
            return result.stdout;
        };
        await put('laoban.json',{name:'sample',templates:{node:'templates/node'}});
        await put('version.txt','1.2.3');
        await put('templates/node/.template.json',{files:{'package.json':{templated:'${}',postProcess:'packageJson()'}}});
        await put('templates/node/package.json',{name:'${packageDetails.name}',version:'${version}',scripts:{build:'echo build',test:'echo test'}});
        for(const name of ['a','b'])await put('modules/'+name+'/package.details.json',{name,template:'node'});
        await run('admin','migration','convert');
        await run('admin','migration','templates');
        await run('admin','migration','project','--test-runner',runner);
        const plan=async(...args:string[])=>JSON.parse(await run('check','--build','--dry-run','--json',...args)) as Plan;
        const withScript=(p:Plan,name:string)=>p.nodes.filter(n=>n.path.at(-1)?.script===name);
        const config='.laoban/laoban.yaml';
        const migrated=await readFile(join(root,config),'utf8');
        assert.equal(withScript(await plan(),'testTypecheck').length,0);
        await put(config,migrated+'\nvariables:\n  testTypecheckCommand: echo typecheck\n');
        for(const selection of [[],['--module','^a$']]){
            const configured=await plan(...selection);
            const checks=withScript(configured,'testTypecheck');
            assert.equal(checks.length,1);
            const check=checks[0]!;
            assert.equal(check.action.command,'echo typecheck');
            assert.equal(check.action.status,true);
            assert.equal(check.singleton,true);
            assert.deepEqual(check.target,{scope:'workspace',module:null});
            const compile=withScript(configured,'compile'),tests=withScript(configured,'test');
            assert.ok(compile.length>0&&tests.length>0);
            assert.ok(compile.every(n=>dependsOn(configured,check.id,n.id)));
            assert.ok(tests.every(n=>dependsOn(configured,n.id,check.id)));
            assert.equal(configured.nodes.filter(n=>n.action.command==='pnpm install').length,1);
        }
    });
}
