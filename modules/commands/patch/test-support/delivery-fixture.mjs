import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {execFileSync} from 'node:child_process';
import {mkdtemp,mkdir,writeFile,readFile,readdir,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
const {encodeArchive}=createRequire(import.meta.url)('@laoban/zip-io');
const bytes=s=>new TextEncoder().encode(s);
export async function deliveryFixture(runCli,t,{fail=false,verificationScript}={}){
    const temp=await mkdtemp(join(tmpdir(),'laoban-patch-'));t.after(()=>rm(temp,{recursive:true,force:true}));
    const root=join(temp,'repo'),incoming=join(temp,'downloads');
    await mkdir(join(root,'.laoban'),{recursive:true});await mkdir(join(root,'modules','a'),{recursive:true});await mkdir(incoming);
    const git=(...args)=>execFileSync('git',['-C',root,...args],{encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
    git('init','-q');git('config','user.name','Test');git('config','user.email','test@example.invalid');git('config','commit.gpgsign','false');
    const put=(name,s)=>writeFile(join(root,name),s);
    await put('.gitignore','*.zip\n.log\n.laoban/config.yaml\n.laoban/sessions/\n.laoban/cache/\n.laoban/status/\n.laoban/profile/\n.laoban/results/\n');
    await put('.laobanKeep','/.laoban/laoban.yaml\n');
    await put('.laoban/laoban.yaml',JSON.stringify({name:'@test/project',scripts:{check:{description:'Verify',script:verificationScript?'global:node verify.cjs':'global:node -e "console.log(\'DELIVERY-CHECK \'+require(\'node:child_process\').execFileSync(\'git\',[\'rev-parse\',\'HEAD\'],{encoding:\'utf8\'}).trim());process.exit('+ (fail?"require('node:fs').readFileSync('source.txt','utf8').trim()==='fixed'?0:7":'0')+')"' }}}));
    await put('.laoban/config.yaml',JSON.stringify({patches:{directory:incoming,gitHistoryDepth:1}}));
    await put('modules/a/module.laoban.yaml',JSON.stringify({name:'a'}));await put('source.txt','original\n');await put('other.txt','original\n');
    if(verificationScript)await put('verify.cjs',verificationScript(temp));
    git('add','.');git('commit','-qm','initial');
    const sha=()=>git('rev-parse','HEAD');
    const make=async (name='one-patch.zip',overrides={},file='source.txt',contents='changed\n')=>{
        const base=sha();await put(file,contents);
        const patch=execFileSync('git',['-C',root,'diff','--binary','--',file],{encoding:'utf8'});
        git('restore','--',file);
        const manifest={version:1,project:'@test/project',baseRevision:base,thread:{id:'review',title:'Review'},change:{id:'first',attempt:1},...overrides};
        const path=join(incoming,name);const files=[['change.yaml',JSON.stringify(manifest)],['change.patch',patch],['commit.txt','fix: verified change\n\nExplain purpose']];
        await writeFile(path,await encodeArchive(files.map(([path,s])=>({path,bytes:bytes(s),modifiedAt:new Date(2000,0,1)}))));
        return path;
    };
    const run=(...args)=>runCli(root,['patch',...args]);
    const ok=async(...args)=>{const r=await run(...args);assert.equal(r.status,0,r.stderr+'\n'+r.stdout);return r.stdout;};
    const bad=async(...args)=>{const r=await run(...args);assert.notEqual(r.status,0,r.stdout);return r;};
    return {temp,root,incoming,git,put,sha,make,run,ok,bad};
}


// Verify the check really ran against the integrated revision, independently
// of console presentation. The child process records its own observed HEAD.
export async function assertCommittedCheck(f,output,revision=f.sha()){
    const committed=output.indexOf('Committed '+revision),started=output.indexOf('Running laoban check');
    assert.ok(committed>=0&&started>committed,output);
    assert.match(output,/Check PASSED/);
    assert.doesNotMatch(output,/DELIVERY-CHECK/);
    const session=output.match(/^Session: ([a-zA-Z0-9_-]+) — checking /m)?.[1];
    assert.ok(session,output);
    const directory=join(f.root,'.laoban','sessions',session,'logs');
    const paths=(await readdir(directory,{recursive:true})).filter(p=>p.endsWith('.log'));
    const logs=await Promise.all(paths.map(p=>readFile(join(directory,p),'utf8')));
    assert.deepEqual(logs.flatMap(log=>log.match(/^DELIVERY-CHECK [a-f0-9]+$/gm)??[]),['DELIVERY-CHECK '+revision]);
}
