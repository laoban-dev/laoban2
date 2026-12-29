import {test} from 'node:test';
import assert from 'node:assert/strict';
import {parseScriptFragments,mergeScriptFragments,resolveScripts,standardExecutorSyntax} from '../src';
import {valueOrThrow} from '@laoban/errors';
import type {JsonValue} from '@laoban/template';

const parse=(data:JsonValue)=>valueOrThrow(parseScriptFragments('fixture',data));
const resolve=(data:ReturnType<typeof parse>)=>valueOrThrow(resolveScripts(standardExecutorSyntax,data));

test('visibility inherits with last-present precedence, and has no execution semantics',()=>{
    const base=parse({helper:{description:'Helper',script:'echo hello'}});
    const hidden=mergeScriptFragments(base,parse({helper:{hidden:true}}));
    const inherited=mergeScriptFragments(hidden,parse({helper:{description:'Helper'}}));
    const visible=mergeScriptFragments(inherited,parse({helper:{hidden:false}}));
    assert.equal(base.helper?.hidden,undefined);
    assert.equal(hidden.helper?.hidden,true);
    assert.equal(inherited.helper?.hidden,true);
    assert.equal(visible.helper?.hidden,false);
    assert.deepEqual(resolve(hidden),resolve(base));
    assert.deepEqual(resolve(visible),resolve(base));
});

test('visibility must be a script-level boolean',()=>{
    for(const hidden of ['true',1,null,{}]){
        const result=parseScriptFragments('fixture',{helper:{hidden}});
        assert.deepEqual('errors' in result?result.errors:[],['fixture.scripts.helper.hidden: expected boolean']);
    }
    const step=parseScriptFragments('fixture',{helper:{script:{command:'echo hello',hidden:true}}});
    assert.deepEqual('errors' in step?step.errors:[],['fixture.scripts.helper.script[0].hidden: unknown or unsupported field']);
});
