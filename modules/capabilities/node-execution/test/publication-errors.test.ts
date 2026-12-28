import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm,stat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {errors,value} from '@laoban/errors';
import type {ShellRunner} from '@laoban/execution';
import {localPublishToken,npmPublishExecutor} from '../src';

const token='fixture-secret-token';
const manifest={name:'@test/pkg',version:'1.2.3',publishConfig:{registry:'https://registry.npmjs.org/'}};
async function fixture(t:import('node:test').TestContext){
    const directory=await mkdtemp(join(tmpdir(),'laoban-publication-errors-'));
    t.after(()=>rm(directory,{recursive:true,force:true}));
    const dist=join(directory,'dist');await mkdir(dist);
    const path=join(dist,'package.json');
    const request={directory,command:'pnpm publish --ignore-scripts --no-git-checks'};
    const run:ShellRunner=async()=>assert.fail('No registry lookup or upload expected');
    const invoke=async(r=run,tokenFor=async()=>token)=>{
        const result=await npmPublishExecutor(r,tokenFor)(request,()=>{});
        assert.ok('errors' in result,JSON.stringify(result));
        const message=result.errors.join('\n');
        assert.doesNotMatch(message,/fixture-secret-token/);
        return message;
    };
    return {directory,path,invoke};
}
test('missing, unreadable, malformed and invalid prepared manifests identify the failing artifact',async t=>{
    const f=await fixture(t);
    assert.match(await f.invoke(),/Cannot read prepared npm manifest .*package[.]json \(ENOENT\)/);
    await mkdir(f.path);
    assert.match(await f.invoke(),/Cannot read prepared npm manifest/);
    await rm(f.path,{recursive:true});
    await writeFile(f.path,'{"secret":"'+token+'"');
    assert.match(await f.invoke(),/Invalid JSON in prepared npm manifest/);
    for(const [input,expected] of [
        [null,/Expected an object/],
        [{...manifest,name:'?'},/Invalid package name/],
        [{...manifest,version:'unknown'},/Invalid package version/],
        [{...manifest,private:true},/Cannot publish private package @test\/pkg@1[.]2[.]3/],
        [{...manifest,publishConfig:{}},/Invalid publication registry for @test\/pkg@1[.]2[.]3/]
    ] as const){
        await writeFile(f.path,JSON.stringify(input));
        assert.match(await f.invoke(),expected);
    }
});
test('credential read errors are actionable without echoing potentially secret exception text',async t=>{
    const f=await fixture(t);
    const fail=async()=>{throw Object.assign(Error(token),{code:'EACCES'});};
    const message=await f.invoke(undefined,fail);
    assert.match(message,/Cannot read publication credentials .*\(EACCES\)/);
    assert.match(message,/Check NPM_TOKEN and the project [.]env file/);
    await mkdir(join(f.directory,'.env'));
    assert.match(await f.invoke(undefined,()=>localPublishToken(f.directory,{})),/Cannot read publication credentials/);
});
test('registry launch failure and upload exception identify package and preserve a redacted cause',async t=>{
    const f=await fixture(t);await writeFile(f.path,JSON.stringify(manifest));
    for(const kind of ['probe throw','probe errors','upload throw','upload errors'] as const){
        const calls:string[]=[];let auth:string|undefined;
        const run:ShellRunner=async(request,sink)=>{
            calls.push(request.command);auth=request.env?.NPM_CONFIG_USERCONFIG;
            if(request.command.startsWith('npm view ')){
                if(kind==='probe throw')throw Error('probe unavailable '+token);
                if(kind==='probe errors')return errors('probe unavailable '+token);
                await sink({channel:'stdout',content:Buffer.from('{"error":{"code":"E404"}}')});
                return value({kind:'exited',code:1});
            }
            if(kind==='upload throw')throw Error('upload connection lost '+token);
            return errors('upload connection lost '+token);
        };
        const message=await f.invoke(run);
        assert.match(message,kind.startsWith('probe')?/registry visibility for @test\/pkg@1[.]2[.]3.*probe unavailable \[REDACTED\]/:/Upload @test\/pkg@1[.]2[.]3.*upload connection lost \[REDACTED\]/);
        assert.equal(calls.length,kind.startsWith('probe')?1:2);
        assert.ok(auth);
        await assert.rejects(stat(auth),{code:'ENOENT'});
    }
    const noToken=await f.invoke(async()=>{throw Error('registry unavailable');},async()=>'');
    assert.match(noToken,/registry visibility for @test\/pkg@1[.]2[.]3.*registry unavailable/);
});
