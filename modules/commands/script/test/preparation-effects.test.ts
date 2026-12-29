import {test} from 'node:test';
import assert from 'node:assert/strict';
import {value} from '@laoban/errors';
import type {ScriptCommandServices} from '../src';
import {localFileAccess} from '@laoban/filesystem-local';
const {runCli}=require('../test-support/cli-fixture.mjs') as {
    runCli:(root:string,args:string[],overrides:Partial<ScriptCommandServices>)=>Promise<{status:number;stdout:string;stderr:string}>
};
const {fixture}=require('../test-support/script-selection-fixture.mjs') as {
    fixture:(t:import('node:test').TestContext)=>Promise<{root:string}>
};

test('preparation selects only required effects and dry plans never allocate a session',async t=>{
    const {root}=await fixture(t);
    const calls:string[]=[];
    const overrides:Partial<ScriptCommandServices>={
        changes:async()=>{calls.push('changes');return {kind:'all',reason:'fixture'};},
        configFiles:{...localFileAccess,inspect:async path=>{
            if(path.endsWith('config.yaml'))calls.push('runtime');
            return localFileAccess.inspect(path);
        }},
        workspaceSelectionDirectories:async()=>{calls.push('inventory');return undefined;},
        observationSource:()=>({
            readStatus:async()=>{calls.push('status');return value([]);},
            readProfile:async()=>{calls.push('profile');return value([]);}
        }),
        sessionStores:()=>{throw Error('Unexpected session allocation');}
    };
    const cases:readonly [string[],string[]][]=[
        [['impact','--make'],['changes','runtime','inventory']],
        [['impact','--build'],['runtime','inventory']],
        [['impact','--build','--module','^alpha$'],['runtime']],
        [['impact','--failing'],['runtime','inventory','status']]
    ];
    for(const [args,expected] of cases){
        const result=await runCli(root,[...args,'--dry-run','--json'],overrides);
        assert.equal(result.status,0,result.stderr);
        assert.deepEqual(calls.splice(0),expected,args.join(' '));
    }
    const invalid=await runCli(root,['impact','--build','--make','--dry-run'],overrides);
    assert.notEqual(invalid.status,0);
    assert.match(invalid.stderr,/Choose only one/);
    assert.deepEqual(calls,[]);
});
