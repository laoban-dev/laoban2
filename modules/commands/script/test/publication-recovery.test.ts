import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {execFileSync} from 'node:child_process';
import {checkPublicationRecovery} from '../src/publication-recovery';
import {isErrors,value} from '@laoban/errors';
import type {GitSnapshot} from '@laoban/module-discovery';
import type {SessionDataAccess} from '@laoban/session';

const sha='a'.repeat(40),other='b'.repeat(40),session='2026-12-28-001-publish';
const snapshot=(commitSha=sha,dirty=false):GitSnapshot=>({
    kind:'repository',commitSha,commitMessage:'release',dirty,changedFiles:dirty?['changed']: []
});
const invocation=(command:string,git:unknown=snapshot())=>({metadata:{command,git}});
const nestedId='003-publishPackages';
const child=(git:unknown=snapshot())=>({schema:1,session,invocationId:nestedId,rootCommand:'publish',invocation:invocation('publishPackages',git)});
const source=(overrides:Partial<SessionDataAccess>={}):SessionDataAccess=>({
    history:async()=>value([]),activity:async()=>({active:false,events:[]}),
    invocation:async()=>invocation('publish',snapshot(other)),
    invocationIds:async()=>[nestedId],invocationMetadata:async()=>child(),
    result:async()=>undefined,plan:async()=>undefined,...overrides
});

test('recovery uses the post-commit nested upload SHA, never the outer start or completion SHA',async()=>{
    const data=source();
    for(const script of ['publishPackages','tagRelease'] as const){
        assert.deepEqual(await checkPublicationRecovery(data,'.',script,session,snapshot()),value(undefined));
        const result=await checkPublicationRecovery(data,'.',script,session,snapshot(other));
        assert.ok(isErrors(result));
        assert.match(result.errors.join('\n'),/HEAD does not match/);
        assert.ok(result.errors.includes('Expected: '+sha));
        assert.ok(result.errors.includes('Current:  '+other));
        assert.match(result.errors.join('\n'),/No release commands were run/);
    }
});
test('missing, corrupt, ambiguous or unclean release evidence fails closed',async()=>{
    for(const data of [
        source({invocation:async()=>undefined}),
        source({invocation:async()=>invocation('check')}),
        source({invocationIds:async()=>[]}),
        source({invocationIds:async()=>[nestedId,'004-publishPackages']}),
        source({invocationMetadata:async()=>({...child(),session:'wrong'})}),
        source({invocationMetadata:async()=>({...child(),invocationId:'wrong'})}),
        source({invocationMetadata:async()=>child(snapshot(sha,true))}),
        source({invocationMetadata:async()=>child({kind:'repository',commitSha:sha})}),
        source({invocationMetadata:async()=>{throw Error('not readable');}})
    ]){
        const result=await checkPublicationRecovery(data,'.','publishPackages',session,snapshot());
        assert.ok(isErrors(result));
        assert.match(result.errors.join('\n'),/does not establish a clean release commit/);
    }
    for(const id of [undefined,'../wrong']){
        assert.ok(isErrors(await checkPublicationRecovery(source(),'.','publishPackages',id,snapshot())));
    }
    assert.ok(isErrors(await checkPublicationRecovery(source(),'.','publishPackages',session,{kind:'unavailable',reason:'not a repository'})));
});
test('standalone upload evidence and successful unchanged standalone preparation are usable',async()=>{
    const upload=source({invocation:async()=>invocation('publishPackages')});
    assert.deepEqual(await checkPublicationRecovery(upload,'.','tagRelease',session,snapshot()),value(undefined));
    const prepared=(end:GitSnapshot,succeeded=true)=>source({
        invocation:async()=>invocation('preparePublish'),
        result:async()=>({schema:1,session,succeeded,completionMetadata:{git:end}})
    });
    assert.deepEqual(await checkPublicationRecovery(prepared(snapshot()),'.','publishPackages',session,snapshot()),value(undefined));
    for(const data of [prepared(snapshot(other)),prepared(snapshot(sha,true)),prepared(snapshot(),false)])
        assert.ok(isErrors(await checkPublicationRecovery(data,'.','publishPackages',session,snapshot())));
    assert.ok(isErrors(await checkPublicationRecovery(prepared(snapshot()),'.','tagRelease',session,snapshot())));
});

const {runCli,sourcePreload,cli}=require('../test-support/cli-fixture.mjs') as {
    runCli:(root:string,args:string[])=>Promise<{status:number;stdout:string;stderr:string}>;
    sourcePreload:string[];cli:string
};

test('real session and Git: normal publish can commit before upload; recovery stops before any command on a different HEAD',async t=>{
    const root=await mkdtemp(join(tmpdir(),'laoban-recovery-'));
    t.after(()=>rm(root,{recursive:true,force:true}));
    await mkdir(join(root,'.laoban'));await mkdir(join(root,'a'));
    await writeFile(join(root,'a','module.laoban.yaml'),JSON.stringify({name:'a'}));
    await writeFile(join(root,'.gitignore'),'.laoban/sessions/\n.laoban/cache/\n.laoban/status/\n.laoban/profile/\n.log\ntrace.txt\nfail-upload\n');
    const nested='global:'+ [process.execPath,...sourcePreload,cli,'publishPackages','--build'].map(s=>'"'+s+'"').join(' ');
    const scripts={
        publish:{description:'Publish',script:[
            {command:'global:git add -A',singleton:true},
            {command:'global:git commit -m release',singleton:true},
            {command:nested,singleton:true}
        ]},
        publishPackages:{description:'Upload',script:{command:'global:node upload.cjs',singleton:true}},
        tagRelease:{description:'Tag',script:{command:'global:node tag.cjs',singleton:true}}
    };
    await writeFile(join(root,'.laoban','laoban.yaml'),JSON.stringify({name:'fixture',scripts}));
    await writeFile(join(root,'upload.cjs'),"const fs=require('node:fs');fs.appendFileSync('trace.txt','upload\\n');if(fs.existsSync('fail-upload'))process.exit(8)");
    await writeFile(join(root,'tag.cjs'),"require('node:fs').appendFileSync('trace.txt','tag\\n')");
    const git=(...args:string[])=>execFileSync('git',args,{cwd:root,encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
    git('init','-b','main');git('config','user.name','Release fixture');git('config','user.email','release@example.invalid');
    git('add','-A');git('commit','-m','initial');const before=git('rev-parse','HEAD');
    await writeFile(join(root,'a','source.txt'),'release source');
    await writeFile(join(root,'fail-upload'),'');
    const first=await runCli(root,['publish','--build']);
    assert.equal(first.status,1,first.stdout+first.stderr);
    const original=first.stdout.match(/^Session: (\S+) — publish /m)?.[1];
    assert.ok(original,first.stdout);
    const release=git('rev-parse','HEAD');
    assert.notEqual(release,before);
    const trace=()=>readFile(join(root,'trace.txt'),'utf8');
    assert.equal(await trace(),'upload\n');
    await rm(join(root,'fail-upload'));
    const noSession=await runCli(root,['publishPackages','--build']);
    assert.equal(noSession.status,1);assert.match(noSession.stderr,/identify the original release/);
    const dry=await runCli(root,['publishPackages','--build','--dry-run']);
    assert.equal(dry.status,0,dry.stderr);
    git('commit','--allow-empty','-m','unrelated');const later=git('rev-parse','HEAD');
    for(const script of ['publishPackages','tagRelease']){
        const failed=await runCli(root,[script,'--build','--session',original]);
        assert.equal(failed.status,1,failed.stdout+failed.stderr);
        assert.match(failed.stderr,/HEAD does not match/);
        assert.ok(failed.stderr.includes(release),failed.stderr);
        assert.ok(failed.stderr.includes(later),failed.stderr);
        assert.equal(await trace(),'upload\n');
        const report=failed.stdout.match(/^Failure report: (.+)$/m)?.[1]?.trim();
        assert.ok(report,failed.stdout);
        assert.match(await readFile(report,'utf8'),/HEAD does not match/);
    }
    git('reset','--hard',release);
    for(const script of ['publishPackages','tagRelease']){
        const recovered=await runCli(root,[script,'--build','--session',original]);
        assert.equal(recovered.status,0,recovered.stdout+recovered.stderr);
    }
    assert.equal(await trace(),'upload\nupload\ntag\n');
});
