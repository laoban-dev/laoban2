import {errorsOrThrow} from '@laoban/errors';
import type {JsonValue} from '../src/index';
import {compileTextTemplate,compileValueTemplate} from '../src/index';
import {valueOrThrow as ok} from '@laoban/errors';
import {test} from 'node:test';
import assert from 'node:assert/strict';


const mark=(s: string)=>'$'+'{'+s+'}';
test('json encoding round-trips native values and escapes quotes, line breaks and backslashes',()=>{
    const render=ok(compileTextTemplate('{"v":'+mark('v|json')+'}'));
    for(const v of [null,false,0,'', 'a"b\\c\n', ['x',0], {x:false}])assert.deepEqual(JSON.parse(ok(render({v}))),{v});
    assert.deepEqual(errorsOrThrow(render({})),['Missing or null template value in {"v":${v|json}}']);
    assert.deepEqual(compileValueTemplate(mark('v|json(1)')),{errors:['${v|json(1)}: json expects no arguments']});
});
