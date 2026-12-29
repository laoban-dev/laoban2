import {test} from 'node:test';
import assert from 'node:assert/strict';
import {reportObservation} from '../src/report-observation';
import {valueOrThrow} from '@laoban/errors';
import type {Observation} from '@laoban/session';

const common:Observation={session:'s',instance:'i',invocation:'check',script:'test',step:1,directory:'m',
    schemaVersion:1,finishedAt:'2026-12-28T10:00:00.000Z'};

test('report observation builds status, profile and exact output without mutating input',()=>{
    const raw=Object.freeze({status:false,errors:Object.freeze(['first','second']),warnings:Object.freeze(['warn']),
        metrics:Object.freeze({count:3}),profile:Object.freeze({durationMs:1.2345678})});
    assert.deepEqual(valueOrThrow(reportObservation(raw,common)),{
        status:{...common,succeeded:false,exitCode:null,errors:['first','second'],warnings:['warn'],metrics:{count:3}},
        profile:{...common,durationNs:1234568},output:'failed 1.234568ms {"count":3}\nfirst\nsecond\n'
    });
    assert.deepEqual(valueOrThrow(reportObservation({status:true},common)),{
        status:{...common,succeeded:true,exitCode:null,errors:[],warnings:[]},profile:undefined,output:'passed \n'
    });
    assert.deepEqual(valueOrThrow(reportObservation({profile:{durationMs:0}},common)),{
        status:undefined,profile:{...common,durationNs:0},output:'0ms \n'
    });
    assert.deepEqual(valueOrThrow(reportObservation({ignored:42},common)),{status:undefined,profile:undefined,output:'\n'});
});

test('invalid extraction fields produce one diagnostic and no partial observation',()=>{
    const invalid:readonly Readonly<Record<string,unknown>>[]=[
        {status:null},{status:'true'},{status:0},{status:true,errors:['contradiction']},{status:false,errors:[1]},
        {status:false,warnings:[null]},{status:true,metrics:[]},{status:false,metrics:{n:'1'}},{status:true,metrics:{n:Infinity}},
        {status:true,metrics:{n:NaN}},{errors:[]},{warnings:[]},{metrics:{}},{profile:null},{profile:{}},
        {profile:{durationMs:'1'}},{profile:{durationMs:-1}},{profile:{durationMs:1e20}},
        {status:false,errors:null,warnings:null,metrics:null,profile:null}
    ];
    for(const raw of invalid)assert.deepEqual(reportObservation(raw,common),{errors:['invalid result observation fields']});
    // The legacy contract validates rounded nanoseconds, not the raw magnitude.
    assert.equal(valueOrThrow(reportObservation({profile:{durationMs:-0.0000001}},common)).profile?.durationNs,-0);
});
