import {test} from 'node:test';
import assert from 'node:assert/strict';
import {errors,value} from '@laoban/errors';
import type {ErrorsOr} from '@laoban/errors';
import type {ExecutionResult} from '@laoban/execution';
import {createInstanceRecorder,sessionEnvironment,inheritedSession} from '../src';
import type {InstanceLogStore,Session} from '../src';

const session:Session={id:'session',rootCommand:'publish',event:async()=>{}};
for(const exclusive of [true,false])for(const result of [value<ExecutionResult>({kind:'exited',code:0}),value<ExecutionResult>({kind:'exited',code:4}),errors('dispatch error')] satisfies ErrorsOr<ExecutionResult>[]){
    test('quiet recorder '+(exclusive?'exclusive':'ordinary')+' '+JSON.stringify(result),async()=>{
        const output:string[]=[],durable:string[]=[],events:string[]=[];
        const decode=(bytes:Uint8Array)=>new TextDecoder().decode(bytes);
        const store:InstanceLogStore={
            acquire:async()=>({
                write:bytes=>{durable.push(decode(bytes));},
                close:async()=>{events.push('closed');},
                replay:async sink=>{assert.ok(events.includes('closed'));events.push('replayed');for(const line of durable)await sink(new TextEncoder().encode(line));}
            }),
            project:async()=>{events.push('projected');}
        };
        const recorder=createInstanceRecorder(store,bytes=>{output.push(decode(bytes));});
        const recorded=await recorder.run(session,{id:'step',path:'step.log',directory:'.',exclusive,quiet:true,header:'command\n'},async sink=>{
            await sink({channel:'stdout',content:new TextEncoder().encode('out\n')});
            await sink({channel:'stderr',content:new TextEncoder().encode('err\n')});
            assert.ok(!output.includes('out\n'));
            return result;
        });
        const failed='errors' in result||result.value.kind==='exited'&&result.value.code!==0;
        assert.deepEqual(recorded.command,result);
        assert.deepEqual(recorded.evidence,[]);
        assert.deepEqual(durable,['out\n','err\n']);
        assert.ok(events.includes('projected'));
        assert.deepEqual(output,failed?['command\n','out\n','err\n']:['command\n']);
        assert.equal(events.includes('replayed'),failed);
    });
}
test('verbosity is explicitly carried and cleared on the existing session environment',()=>{
    assert.equal(inheritedSession(sessionEnvironment(session,'root','instance',true))?.verbose,true);
    assert.equal(inheritedSession(sessionEnvironment(session,'root','instance',false))?.verbose,undefined);
});
