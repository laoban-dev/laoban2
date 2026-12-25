import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,rm,readdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
export const debtFixture=async(runCli,t)=>{
    const root=await mkdtemp(join(tmpdir(),'laoban-cli-debt-'));
    t.after(()=>rm(root,{recursive:true,force:true}));
    const marker=join(root,'.laoban');
    await mkdir(marker);
    const put=(name,doc)=>writeFile(join(marker,name),JSON.stringify(doc));
    await put('components.yaml',{execution:{},foundation:{},future:{}});
    await put('shared.yaml',{architecture:{description:'Architecture'},performance:{description:'Performance'}});
    await put('debt-types.yaml',{parents:['shared'],performance:{inScope:false,reason:'Later'}});
    await put('debt.yaml',{execution:{boundary:{type:'architecture',description:'Boundary issue',evidence:'Example'},
        slow:{type:'performance',description:'Deferred issue'}},foundation:{coupling:{type:'architecture',description:'Coupling'}}});
    return {root,marker,put,run:(args,overrides)=>runCli(root,args,overrides)};
};
