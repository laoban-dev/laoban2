import {test} from 'node:test';
import assert from 'node:assert/strict';
import {windowsAdministrator,protectPoolDirectory,windowsPoolNetwork} from '../src/pool-network';
import {requireElevation} from '../src/elevation';
import {poolPowerShellError} from '../src/pool-powershell';
import type {PowerShellInput} from '../src/pool-powershell';

test('administrator preflight checks elevated token and rejects unknown answers',async()=>{
    const run=(answer:string):PowerShellInput=>async(_op,script,input,diagnostics)=>{
        assert.match(script,/IsInRole.*Administrator/);
        assert.deepEqual(input,{});assert.equal(diagnostics,'safe');
        return answer;
    };
    assert.equal(await windowsAdministrator(run('True')),true);
    assert.equal(await windowsAdministrator(run('False')),false);
    await assert.rejects(windowsAdministrator(run('')),/Could not determine/);
});
test('native error diagnostics are opt-in and secret-bearing operations remain masked',async()=>{
    assert.match(poolPowerShellError('Protect pool directory',1,'Set-Acl: Access denied','safe').message,/Set-Acl: Access denied/);
    assert.doesNotMatch(poolPowerShellError('Provision account',1,'password=secret').message,/secret/);
    const calls:(string|undefined)[]=[];
    const run:PowerShellInput=async(_op,_script,_input,diagnostics)=>{calls.push(diagnostics);return 'true';};
    const network=windowsPoolNetwork(run);
    const share={name:'test',directory:'test',unc:'test'};
    await protectPoolDirectory('test',run);
    await network.ensureShare(share,'owner');
    await network.ensureFirewall('owner');
    await network.ensureAccount({name:'account',owner:'owner',password:'secret',shares:[share]});
    assert.deepEqual(calls,['safe','safe','safe',undefined]);
});

test('an unavailable token check fails closed with useful diagnostic output',async()=>{
    const messages:string[]=[];
    await assert.rejects(requireElevation({administrator:async()=>{throw Error('token unavailable');},report:m=>messages.push(m)}),
        /Could not determine Windows administrator privileges.*token unavailable.*No changes were made/);
    assert.deepEqual(messages,['Checking Windows administrator privileges','Windows administrator privileges: unknown']);
});
