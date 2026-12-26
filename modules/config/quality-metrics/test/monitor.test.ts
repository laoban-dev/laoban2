import {test} from 'node:test';
import assert from 'node:assert/strict';
import {valueOrThrow} from '@laoban/errors';
import {evaluateMetrics,parseMetricsConfig,updateRatchets} from '../src';
import type {MetricDefinitions,MetricsConfig,MetricMeasurements,RatchetOperation} from '../src';

const definitions:MetricDefinitions={quality:{
    count:{direction:'lower',target:0,kind:'count'},
    coverage:{direction:'higher',target:95,kind:'number'},
    invariant:{direction:'lower',target:0,kind:'count'}
}};
const config:MetricsConfig={quality:{count:{enforcement:'monitor'},coverage:{enforcement:'monitor'}}};
test('monitor acquires values without warning on either side of the target',()=>{
    assert.deepEqual(valueOrThrow(parseMetricsConfig(config,definitions)),config);
    assert.deepEqual(evaluateMetrics(config,definitions,{quality:{
        count:{values:{a:12,b:0}},coverage:{values:{a:80,b:99}}
    }}),[
        {family:'quality',metric:'count',enforcement:'monitor',target:0,scope:'a',actual:12,limit:0,status:'pass'},
        {family:'quality',metric:'count',enforcement:'monitor',target:0,scope:'b',actual:0,limit:0,status:'pass'},
        {family:'quality',metric:'coverage',enforcement:'monitor',target:95,scope:'a',actual:80,limit:95,status:'pass'},
        {family:'quality',metric:'coverage',enforcement:'monitor',target:95,scope:'b',actual:99,limit:95,status:'pass'}
    ]);
});
test('monitor distinguishes missing, invalid and incomplete evidence from actual zero',()=>{
    const single:MetricsConfig={quality:{count:{enforcement:'monitor'}}};
    const cases:readonly [MetricMeasurements,string][]=[
        [{},'measurement missing'],
        [{quality:{count:{values:{}}}},'invalid or empty measurement'],
        [{quality:{count:{values:{a:NaN}}}},'invalid or empty measurement'],
        [{quality:{count:{values:{a:0},errors:['read failed']}}},'read failed']
    ];
    for(const [measured,reason] of cases)assert.deepEqual(evaluateMetrics(single,definitions,measured),[
        {family:'quality',metric:'count',enforcement:'monitor',target:0,status:'warning',reason}
    ]);
});
test('monitor never participates in baseline maintenance, while other policies remain enforced',()=>{
    const mixed:MetricsConfig={quality:{count:{enforcement:'monitor'},invariant:{enforcement:'gate'},coverage:{enforcement:'ratchet',values:{a:90}}}};
    const measurement={quality:{count:{values:{a:42}},invariant:{values:{a:1}},coverage:{values:{a:89}}}};
    assert.deepEqual(evaluateMetrics(mixed,definitions,measurement).map(d=>[d.metric,d.status]),
        [['count','pass'],['invariant','error'],['coverage','error']]);
    for(const operation of ['initial','tighten','force'] satisfies RatchetOperation[]){
        const updated=valueOrThrow(updateRatchets(mixed,definitions,{quality:{coverage:{values:{a:92}}}},operation));
        assert.deepEqual(updated.config.quality?.count,{enforcement:'monitor'});
        assert.deepEqual(updated.config.quality?.invariant,{enforcement:'gate'});
        assert.ok(updated.changes.every(c=>c.metric==='coverage'));
    }
    const invalid=parseMetricsConfig({quality:{count:{enforcement:'monitor',values:{a:0}}}},definitions);
    assert.deepEqual('errors' in invalid?invalid.errors:[],['quality.count: values are only for ratchet enforcement']);
});
