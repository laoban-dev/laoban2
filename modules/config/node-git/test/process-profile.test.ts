import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {existsSync} from 'node:fs';
import {parseGitProcessTrace,profileGitProcesses} from '../src/process-profile';

const trace=(...events:unknown[])=>events.map(event=>JSON.stringify(event)).join('\n');
test('Trace2 retains only completed Git process timings, not arguments or paths',()=>{
    assert.deepEqual(parseGitProcessTrace(trace(
        {event:'start',argv:['git','private-secret']},{event:'cmd_name',name:'rev-parse'},
        {event:'exit',t_abs:0.035,code:1},{event:'atexit',t_abs:0.036}
    )),{samples:{'git.rev-parse':[35_000_000]},incomplete:0});
    assert.deepEqual(parseGitProcessTrace(trace({event:'start'},{event:'cmd_name',name:'private-secret'},{event:'exit',t_abs:0})),
        {samples:{'git.other':[0]},incomplete:0});
    for(const text of ['',trace({event:'start'}),trace({event:'exit',t_abs:1}),
        trace({event:'start'},{event:'exit',t_abs:-1}),trace({event:'start'},{event:'exit',t_abs:1},{event:'exit',t_abs:2}),
        trace({event:'start'},{event:'exit',t_abs:1})+'\n{broken']){
        assert.deepEqual(parseGitProcessTrace(text),{samples:{},incomplete:1});
    }
});

test('native process trace isolates concurrent commands, includes nested and failed Git, and cleans up',async()=>{
    const original=process.env.GIT_TRACE2_EVENT;
    const directories:string[]=[];
    const run=async(count:number)=>{
        let observed:unknown;
        const result=await profileGitProcesses(async env=>{
            directories.push(env.GIT_TRACE2_EVENT!);
            // The wrapper Node process launches Git, as a real test worker would.
            const script='const {spawnSync}=require("node:child_process"); for(let i=0;i<'+count+';i++) {const r=spawnSync("git",["--version"]); if(r.status!==0)process.exit(3)}; const r=spawnSync("git",["--not-a-real-option"]); if(r.status===0||r.status===null)process.exit(4)';
            await promisify(execFile)(process.execPath,['-e',script],{env:{...process.env,...env}});
            return count;
        },profile=>{
            assert.equal(profile.incomplete,0);
            assert.equal(profile.samples['git.version']?.length,count);
            assert.equal(profile.samples['git.other']?.length,1);
            observed=profile;
        });
        assert.equal(result,count);
        assert.ok(observed);
    };
    await Promise.all([run(1),run(2)]);
    assert.equal(new Set(directories).size,2);
    assert.ok(directories.every(dir=>!existsSync(dir)));
    assert.equal(process.env.GIT_TRACE2_EVENT,original);
    const failure=new Error('original failure');
    await assert.rejects(profileGitProcesses(async()=>{throw failure;},()=>{}),error=>error===failure);
});
