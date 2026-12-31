import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,writeFile,mkdir,readFile,symlink} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
import {runCli} from '../test-support/cli-fixture';

async function repository(t:{after:(fn:()=>Promise<void>)=>void}){
    const root=await mkdtemp(join(tmpdir(),'laoban-release-notes-'));
    t.after(()=>rm(root,{recursive:true,force:true}));
    const git=(...args:string[])=>execFileSync('git',['-C',root,...args],{encoding:'utf8'}).trim();
    git('init','-q','-b','main');git('config','user.name','Tester');git('config','user.email','test@example.invalid');
    git('config','commit.gpgSign','false');
    const commit=(message:string)=>{git('commit','--allow-empty','-m',message);return git('rev-parse','HEAD');};
    const run=async(...args:string[])=>runCli(root,['release','notes',...args]);
    const ok=async(...args:string[])=>{const result=await run(...args);assert.equal(result.status,0,result.stderr);return result.stdout;};
    return {root,git,commit,run,ok};
}

test('prepare reuses the exact Git range, the authored version and the existing clipboard',async t=>{
    const {root,git,commit,ok,run}=await repository(t);
    const initial=commit('old baseline');git('tag','v1.0.0');
    const prior=commit('already released');git('tag','v1.1.0');
    const legacy=commit('fix: older patch\n\nOld body\n\nDevelopment-Thread: release\nChange-Id: older\nChange-Attempt: 1');
    const modern=commit('feat: new patch\n\nNew body\n\nDevelopment-Thread: release\nChange-Id: new\nChange-Attempt: 1\nPatch-Number: 313\nDelivery-Zip: release-history.zip');
    const head=commit('docs: manual\n\nManual body');
    await mkdir(join(root,'.laoban'));await writeFile(join(root,'.laoban','version.yaml'),'version: "1.2.0"\nalpha: 0\nbeta: 0\nrc: 0\n');
    await mkdir(join(root,'nested'));const before=git('status','--porcelain'),tags=git('tag');
    const data=JSON.parse(await ok('prepare','--json','--directory',join(root,'nested')));
    assert.equal(data.plannedVersion,'1.2.0');assert.equal(data.notesPath,'docs/releases/1.2.0.md');
    assert.equal(data.revision,head);assert.equal(data.baseline.revision,prior);assert.equal(data.target,null);
    assert.equal(data.dirty,true);
    assert.deepEqual(data.commits.map((c:{revision:string})=>c.revision),[head,modern,legacy]);
    assert.equal(data.commits[0].delivery,null);assert.equal(data.commits[1].delivery.patchNumber,313);
    assert.equal(data.commits[2].delivery.patchNumber,undefined);
    const comparison=await runCli(root,['release','changes','--json']);
    assert.equal(comparison.status,0,comparison.stderr);
    const {plannedVersion,notesPath,...evidence}=data;
    assert.deepEqual(evidence,JSON.parse(comparison.stdout),'notes must retain all comparison evidence');
    const override=JSON.parse(await ok('prepare','--version','2.0.0','--since','1.0.0','--json'));
    assert.equal(override.plannedVersion,'2.0.0');assert.equal(override.baseline.revision,initial);
    assert.equal(override.commits.length,4);
    const copied:string[]=[];
    const result=await runCli(root,['release','notes','prepare','--clip'],{copyToClipboard:async text=>{copied.push(text);}});
    assert.equal(result.status,0,result.stderr);assert.deepEqual(copied,[result.stdout]);
    for(const expected of ['# 1.2.0','Old body','New body','Manual body','release-history.zip','"patchNumber": 313'])
        assert.ok(result.stdout.includes(expected),expected);
    assert.match((await run('prepare','--since','9.0.0')).stderr,/Unknown local release/);
    assert.equal(git('status','--porcelain'),before);assert.equal(git('rev-parse','HEAD'),head);assert.equal(git('tag'),tags);
});

test('plain Git repo can prepare a first release and retain approved notes without replacing files',async t=>{
    const {root,git,commit,ok,run}=await repository(t);
    const head=commit('initial release');
    assert.match((await run('prepare')).stderr,/--version/);
    const data=JSON.parse(await ok('prepare','--version','1.0.0','--json'));
    assert.equal(data.baseline,null);assert.equal(data.commits[0].revision,head);
    const file=join(root,'draft.md'),destination=join(root,'docs','releases','1.0.0.md');
    const content='# 1.0.0\n\n- Café\n';
    await writeFile(file,content.replaceAll('\n','\r\n'));
    await mkdir(join(root,'nested'));
    assert.match(await ok('save','draft.md','--version','1.0.0','--directory',join(root,'nested')),/docs\/releases\/1.0.0.md/);
    assert.equal(await readFile(destination,'utf8'),content);
    await writeFile(file,'Replacement');
    assert.match((await run('save','draft.md','--version','1.0.0')).stderr,/already exist.*edit the existing file/);
    assert.equal(await readFile(destination,'utf8'),content);
    assert.match((await run('save','draft.md','--version','../2.0.0')).stderr,/Invalid SemVer/);
    await writeFile(file,' \n');
    assert.match((await run('save','draft.md','--version','1.1.0')).stderr,/empty/);
    await assert.rejects(readFile(join(root,'docs','releases','1.1.0.md')));
    await mkdir(join(root,'.laoban'));
    await writeFile(join(root,'.laoban','version.yaml'),'version: "1.1.0"\nalpha: 0\nbeta: 0\nrc: 0\n');
    await writeFile(file,'# 1.1.0\n');
    assert.match(await ok('save','draft.md'),/docs\/releases\/1.1.0.md/);
    assert.equal(await readFile(join(root,'docs','releases','1.1.0.md'),'utf8'),'# 1.1.0\n');
    assert.equal(git('rev-parse','HEAD'),head);assert.equal(git('tag'),'');
});

test('save refuses linked target directories and malformed configured versions',async t=>{
    const {root,commit,run}=await repository(t);commit('initial');
    await mkdir(join(root,'.laoban'));
    await writeFile(join(root,'.laoban','version.yaml'),'version: invalid\n');
    assert.match((await run('prepare')).stderr,/version.yaml/);
    await writeFile(join(root,'.laoban','version.yaml'),'version: "2.0.0"\nalpha: 0\nbeta: 0\nrc: 0\n');
    await writeFile(join(root,'draft.md'),'# 2.0.0\n');
    await mkdir(join(root,'other'));
    await symlink(join(root,'other'),join(root,'docs'),'junction');
    const result=await run('save','draft.md');
    assert.notEqual(result.status,0);assert.match(result.stderr,/Nonordinary target ancestor/);
    await assert.rejects(readFile(join(root,'other','releases','2.0.0.md')));
});
