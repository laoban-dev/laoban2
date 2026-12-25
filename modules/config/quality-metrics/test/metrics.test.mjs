import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
const {parseMetricsConfig,evaluateMetrics,updateRatchets}=createRequire(import.meta.url)('../src');
const definitions={quality:{debt:{direction:'lower',target:0,kind:'count'},coverage:{direction:'higher',target:95,kind:'number'}}};
const config=(enforcement,values,metric='debt')=>({quality:{[metric]:{enforcement,...(values===undefined?{}:{values})}}});
const measurement=(values,metric='debt',errors)=>({quality:{[metric]:{values,...(errors?{errors}:{})}}});
const result=(mode,values,actual,metric='debt')=>evaluateMetrics(config(mode,values,metric),definitions,measurement(actual,metric));
const states=decisions=>decisions.map(({scope,status})=>[scope,status]);

test('opt-in, warning, ratchet and gate share actual counts but not enforcement',()=>{
    assert.deepEqual(evaluateMetrics({},definitions,{}),[]);
    assert.deepEqual(evaluateMetrics(config('ignore'),definitions,{}),[]);
    assert.deepEqual(states(result('warning',undefined,{a:2,b:0})),[['a','warning'],['b','pass']]);
    assert.deepEqual(states(result('gate',undefined,{a:2,b:0})),[['a','error'],['b','pass']]);
    assert.deepEqual(states(result('ratchet',{a:2,b:3,c:2,d:0},{a:2,b:2,c:3,d:0,e:1,f:0})),
        [['a','warning'],['b','warning'],['c','error'],['d','pass'],['e','error'],['f','pass']]);
});
test('improvements in one scope cannot offset a regression in another',()=>{
    const decisions=result('ratchet',{a:10,b:2},{a:0,b:3});
    assert.deepEqual(states(decisions),[['a','pass'],['b','error']]);
    assert.equal(decisions[1].limit,2);
});
test('higher-is-better definition owns direction and target, including stricter ratchets',()=>{
    assert.deepEqual(states(result('gate',undefined,{a:94.5,b:95,c:99},'coverage')),
        [['a','error'],['b','pass'],['c','pass']]);
    assert.deepEqual(states(result('ratchet',{a:90,b:90,c:98,d:99},{a:90,b:91,c:97,d:100},'coverage')),
        [['a','warning'],['b','warning'],['c','error'],['d','pass']]);
});
test('uninitialised and incomplete values never pass; warning-only failures remain warnings',()=>{
    assert.match(result('ratchet',undefined,{a:0})[0].reason,/--initial/);
    for(const mode of ['gate','ratchet','warning']){
        const c=config(mode,mode==='ratchet'?{a:0}:undefined);
        for(const observed of [{},measurement({a:0},'debt',['read failed']),measurement({}),measurement({a:NaN}),measurement({b:0})]){
            if(mode!=='ratchet'&&observed.quality?.debt.values.b===0)continue;
            const decisions=evaluateMetrics(c,definitions,observed);
            assert.ok(decisions.length);assert.ok(decisions.every(d=>d.status===(mode==='warning'?'warning':'error')));
        }
    }
});
test('schema rejects unknown names, modes, bad or misplaced limits, duplicate authority',()=>{
    for(const raw of [null,[],{unknown:{}},{quality:{unknown:{enforcement:'gate'}}},
        config('typo'),config('gate',{a:0}),config('warning',{a:0}),config('ignore',{a:0}),
        config('ratchet',{a:-1}),config('ratchet',{a:1.1}),config('ratchet',{a:null}),config('ratchet',{a:Infinity}),
        {quality:{debt:{enforcement:'gate',direction:'lower'}}}, {quality:{debt:{enforcement:'gate',target:0}}}])
        assert.ok(parseMetricsConfig(raw,definitions).errors,JSON.stringify(raw));
    const valid=config('ratchet',{a:0,b:2});
    assert.deepEqual(parseMetricsConfig(valid,definitions).value,valid);
    assert.deepEqual(parseMetricsConfig(config('ratchet',{}),definitions).value,config('ratchet',{}));
});
test('initial establishes only missing baselines, including measured zeros',()=>{
    const c={quality:{debt:{enforcement:'ratchet'},coverage:{enforcement:'ratchet',values:{a:90}}}};
    const before=structuredClone(c);
    const update=updateRatchets(c,definitions,measurement({a:2,b:0}),'initial').value;
    assert.deepEqual(update.config,{quality:{debt:{enforcement:'ratchet',values:{a:2,b:0}},coverage:c.quality.coverage}});
    assert.deepEqual(c,before);
    assert.ok(update.changes.every(x=>x.previous===undefined&&!x.regression));
    assert.deepEqual(updateRatchets(update.config,definitions,{},'initial').value.changes,[]);
});
test('tighten never relaxes in either direction, including unseen scopes',()=>{
    const c={quality:{debt:{enforcement:'ratchet',values:{a:4,b:2}},coverage:{enforcement:'ratchet',values:{a:90,b:94}}}};
    const m={quality:{debt:{values:{a:2,b:3,new:7}},coverage:{values:{a:92,b:93}}}};
    const updated=updateRatchets(c,definitions,m,'tighten').value;
    assert.deepEqual(updated.config.quality.debt.values,{a:2,b:2,new:0});
    assert.deepEqual(updated.config.quality.coverage.values,{a:92,b:94});
    assert.equal(updated.changes.some(x=>x.regression),false);
    assert.equal(updated.changes.length,3);
    assert.ok(updateRatchets(config('ratchet'),definitions,measurement({a:1}),'tighten').errors);
});
test('force explicitly accepts regressions, never changes modes or nonratchets',()=>{
    const c={quality:{debt:{enforcement:'ratchet',values:{a:2,b:4}},coverage:{enforcement:'gate'}}};
    const update=updateRatchets(c,definitions,measurement({a:3,b:2,new:1}),'force').value;
    assert.deepEqual(update.config.quality.debt.values,{a:3,b:2,new:1});
    assert.deepEqual(update.config.quality.coverage,c.quality.coverage);
    assert.deepEqual(update.changes.map(x=>[x.scope,x.regression]),[['a',true],['b',false],['new',true]]);
    const h=updateRatchets(config('ratchet',{a:90},'coverage'),definitions,measurement({a:89},'coverage'),'force').value;
    assert.equal(h.changes[0].regression,true);
});
test('incomplete or invalid acquisition prevents all baseline edits, even force',()=>{
    const c={quality:{debt:{enforcement:'ratchet',values:{a:2}},coverage:{enforcement:'ratchet',values:{a:90}}}};
    const before=structuredClone(c);
    for(const mode of ['tighten','force']){
        for(const measurements of [
            measurement({a:0}),{quality:{debt:{values:{a:1}},coverage:{values:{b:100}}}},
            {quality:{debt:{values:{a:1}},coverage:{values:{a:99},errors:['missing source']}}}
        ])assert.ok(updateRatchets(c,definitions,measurements,mode).errors);
    }
    assert.ok(updateRatchets(config('ratchet'),definitions,measurement({a:0},'debt',['failed']),'initial').errors);
    assert.deepEqual(c,before);
});
