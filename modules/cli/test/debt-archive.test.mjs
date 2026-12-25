import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {execFileSync} from 'node:child_process';
import {mkdtemp,mkdir,writeFile,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,dirname} from 'node:path';
import {runCli} from '../test-support/cli-fixture.mjs';

const {decodeArchive}=createRequire(import.meta.url)('@laoban/zip-io');
const fixture=async t=>{
    const root=await mkdtemp(join(tmpdir(),'laoban-debt-archive-'));
    t.after(()=>rm(root,{recursive:true,force:true}));
    return root;
};
const success=async (cwd,...args)=>{
    const result=await runCli(cwd,args);
    assert.equal(result.status,0,result.stderr);
    return result.stdout;
};
const knowledge={
    '.laoban/components.yaml':'example: {}\n',
    '.laoban/bundles/review-types.yaml':'architecture:\n  description: Boundary issue\nperformance:\n  description: Expensive operation\n',
    '.laoban/debt-types.yaml':'parents: [bundles/review-types]\nperformance:\n  inScope: false\n  reason: Deferred\n',
    '.laoban/debt.yaml':'example:\n  boundary:\n    type: architecture\n    description: An active finding\n  slow:\n    type: performance\n    description: A deferred finding\n'
};
const localState={
    '.laoban/config.yaml':'local:\n  workers: 2\n',
    '.laoban/sessions/old/session.json':'{}\n',
    '.laoban/profile/by-module/private.jsonl':'{}\n',
    '.laoban/status/by-module/private.jsonl':'{}\n',
    '.laoban/results/private.json':'{}\n'
};
async function put(root,files){
    for(const [relative,contents] of Object.entries(files)){
        const file=join(root,relative);await mkdir(dirname(file),{recursive:true});await writeFile(file,contents);
    }
}
const readDebt=async root=>JSON.parse(await success(root,'debt','--include-out-of-scope','--json'));
async function assertDebtRoundTrip(workspace,extracted){
    await put(workspace,{...knowledge,...localState});
    execFileSync('git',['init','-q',workspace]);
    const before=await readDebt(workspace);
    assert.deepEqual(before.findings.map(f=>f.id),['boundary','slow']);
    assert.deepEqual(before.types.map(t=>[t.name,t.inScope]),[['architecture',true],['performance',false]]);
    const archive=decodeArchive(await readFile((await success(workspace,'zip')).trim()));
    const members=new Map(archive.map(f=>[f.path,f.bytes]));
    for(const [relative,contents] of Object.entries(knowledge)){
        assert.ok(members.has(relative),workspace+': missing '+relative);
        assert.equal(Buffer.from(members.get(relative)).toString(),contents,relative);
    }
    for(const relative of Object.keys(localState))assert.ok(!members.has(relative),workspace+': leaked '+relative);
    await mkdir(extracted,{recursive:true});
    for(const file of archive){
        const destination=join(extracted,file.path);
        await mkdir(dirname(destination),{recursive:true});await writeFile(destination,file.bytes);
    }
    assert.deepEqual(await readDebt(extracted),before);
}

test('repository keep rules preserve authored debt, inherited types and scope through a review ZIP',async t=>{
    const root=await fixture(t),workspace=join(root,'workspace');
    await put(workspace,{
        '.laobanKeep':await readFile(new URL('../../../.laobanKeep',import.meta.url)),
        '.gitignore':'*.zip\n',
        '.laoban/laoban.yaml':'name: example\n'
    });
    await assertDebtRoundTrip(workspace,join(root,'extracted'));
});

test('every built-in init demo preserves subsequently authored debt in its review ZIP',async t=>{
    const root=await fixture(t);
    await success(root,'init','--all','--directory','demos');
    for(const demo of ['java','react','standard','typescript']){
        await assertDebtRoundTrip(join(root,'demos',demo),join(root,'extracted',demo));
    }
});
