import {test} from 'node:test';
import assert from 'node:assert/strict';
import type {ServiceDefinition} from '@laoban/service';
import {renderWinSwXml,windowsArguments} from '../src/configuration';
import {decodeWindowsService} from '../src/host';

const definition:ServiceDefinition={
    id:'laoban-worker1',displayName:'Phil & <worker> "one"',
    process:{executable:'C:\\Program Files\\nodejs\\node.exe',args:['C:\\laoban & tools\\index.js','admin','worker','start','--name','worker 1'],workingDirectory:'C:\\laoban & tools'},
    gracefulStop:{executable:'C:\\Program Files\\nodejs\\node.exe',args:['stop','worker 1'],workingDirectory:'C:\\laoban & tools'},
    startup:'automatic',stopTimeoutMs:6000,restartOnFailure:{delayMs:2000}
};

test('Windows argument quoting preserves empty, embedded quotes, trailing backslashes and literal metacharacters',()=>{
    assert.equal(windowsArguments(['','plain','two words','a"b','C:\\end\\','& | < > ^']),
        String.raw`"" "plain" "two words" "a\"b" "C:\end\\" "& | < > ^"`);
    assert.equal(windowsArguments([String.raw`x\"y`]),String.raw`"x\\\"y"`);
    assert.equal(windowsArguments([]),'');
});

test('WinSW 2.x XML uses explicit start/stop arguments, escapes text and only requests restart recovery',()=>{
    const xml=renderWinSwXml(definition);
    assert.match(xml,/<id>laoban-worker1<\/id>/);
    assert.ok(xml.includes('<name>Phil &amp; &lt;worker&gt; &quot;one&quot;</name>'));
    assert.ok(xml.includes('<description>Phil &amp; &lt;worker&gt; &quot;one&quot;</description>'));
    assert.ok(xml.includes('<startarguments>&quot;C:\\laoban &amp; tools\\index.js&quot;'));
    assert.ok(xml.includes('<workingdirectory>C:\\laoban &amp; tools</workingdirectory>'));
    assert.ok(xml.includes('<stopexecutable>C:\\Program Files\\nodejs\\node.exe</stopexecutable>'));
    assert.ok(xml.includes('<stoparguments>&quot;stop&quot; &quot;worker 1&quot;</stoparguments>'));
    assert.match(xml,/<startmode>Automatic<\/startmode>/);
    assert.match(xml,/<user>LocalService<\/user>/);
    assert.ok(xml.includes('<logpath>%BASE%\\logs</logpath>'));
    assert.match(xml,/<onfailure action="restart" delay="2 sec"\/>/);
    assert.doesNotMatch(xml,/<stoptimeout>|<arguments>|LocalSystem|action="reboot"/);
    const {restartOnFailure,...manual}=definition;
    const other=renderWinSwXml({...manual,startup:'manual'},'NetworkService');
    assert.match(other,/<startmode>Manual<\/startmode>/);
    assert.match(other,/<user>NetworkService<\/user>/);
    assert.match(other,/<description>[^<]+<\/description>/);
    assert.match(renderWinSwXml(definition,'LocalSystem'),/<description>[^<]+<\/description>/);
    assert.doesNotMatch(other,/<onfailure/);
});

test('unsupported WinSW settings fail before installing a service',()=>{
    const {gracefulStop,...noStop}=definition;
    assert.ok(gracefulStop);
    const invalid:ServiceDefinition[]=[
        noStop,{...definition,id:'../outside'},
        {...definition,process:{...definition.process,executable:'node.exe'}},
        {...definition,process:{...definition.process,args:['%HOME%']}},
        {...definition,process:{...definition.process,args:['bad\u0000arg']}},
        {...definition,gracefulStop:{...gracefulStop,args:[]}},
        {...definition,gracefulStop:{...gracefulStop,workingDirectory:'C:\\other'}},
        {...definition,stopTimeoutMs:0},
        {...definition,restartOnFailure:{delayMs:1500}}
    ];
    for(const value of invalid)assert.throws(()=>renderWinSwXml(value));
});

test('SCM JSON distinguishes all supported states and absence, never treats ambiguous output as absent',()=>{
    const path='"C:\\service.exe"';
    for(const [State,state] of [['Stopped','stopped'],['Running','running'],['Start Pending','starting'],['Stop Pending','stopping']])
        assert.deepEqual(decodeWindowsService(JSON.stringify({State,PathName:path})),{state,pathName:path});
    assert.equal(decodeWindowsService('null\r\n'),undefined);
    for(const output of ['', '{}', '[]','{"State":"Paused","PathName":"service.exe"}','{"State":"Stopped"}','access denied'])
        assert.throws(()=>decodeWindowsService(output));
});
