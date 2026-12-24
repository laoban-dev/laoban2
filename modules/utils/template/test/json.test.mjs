import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
const {compileTextTemplate,compileValueTemplate}=require('../src/index');
const {valueOrThrow:ok}=require('@laoban/errors');
const mark=s=>'$'+'{'+s+'}';
test('json encoding round-trips native values and escapes quotes, line breaks and backslashes',()=>{
    const render=ok(compileTextTemplate('{"v":'+mark('v|json')+'}'));
    for(const v of [null,false,0,'', 'a"b\\c\n', ['x',0], {x:false}])assert.deepEqual(JSON.parse(ok(render({v}))),{v});
    assert.match(render({}).errors.join(' '),/Missing/);
    assert.match(compileValueTemplate(mark('v|json(1)')).errors.join(' '),/no arguments/);
});
