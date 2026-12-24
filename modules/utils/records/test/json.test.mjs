import {createRequire} from 'node:module';
import {test} from 'node:test';
import assert from 'node:assert/strict';
const require=createRequire(import.meta.url);
const {isJsonObject,ownJsonProperty}=require('../src/index');
test('shared JSON object and own-property helpers preserve values and distinguish absent from null',()=>{
    for(const input of [undefined,null,0,false,'',[],[{}]])assert.equal(isJsonObject(input),false);
    const object=JSON.parse('{"zero":0,"empty":"","false":false,"null":null,"__proto__":42}');
    assert.equal(isJsonObject(object),true);
    for(const k of Object.keys(object))assert.equal(ownJsonProperty(object,k),object[k]);
    assert.equal(ownJsonProperty(object,'missing'),undefined);
    assert.equal(ownJsonProperty(object,'toString'),undefined);
    assert.equal(ownJsonProperty(object,'constructor'),undefined);
    assert.equal(ownJsonProperty(object,'__proto__'),42);
    assert.equal(Object.getPrototypeOf(object),Object.prototype);
});
