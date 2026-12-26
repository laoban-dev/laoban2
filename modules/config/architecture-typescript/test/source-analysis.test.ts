import {test} from 'node:test';
import assert from 'node:assert/strict';
import {valueOrThrow} from '@laoban/errors';
import {typescriptSource} from '../src';

test('the extracted analyser supplies facts without an architecture module or policy',()=>{
    const file='src/example.ts';
    assert.deepEqual(valueOrThrow(typescriptSource({file,text:[
        'import fs from "node:fs";',
        'class Example extends Base {}',
        'process.cwd();'
    ].join('\n')})),{
        classes:[{file,line:2,name:'Example',extendsImplementation:true}],
        imports:[{file,line:1,name:'node:fs',builtin:true}],
        globals:[{file,line:3,name:'process'}]
    });
});
