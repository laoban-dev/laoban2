import {test} from 'node:test';
import assert from 'node:assert/strict';
import {compileHistoryQuery} from '../src/history-command';
import type {HistoryDetail,HistoryOptions} from '../src/history-command';
import {compileSelection} from '@laoban/module-discovery';

const session='2026-12-29-001-check';
const messages={
    operation:'--operation git supports --script, --session, --invocation, --folder, --full and --json; it cannot attribute workspace commands to individual modules',
    timeline:'--timeline requires complete workspace intervals; use --script, --session, --invocation, --successful or --full (not --critical-path, --last, --sort or module selectors)',
    criticalPath:'--critical-path requires an unfiltered module graph; use --script, --session, --invocation or --successful (not --full, --last, --sort or module selectors)',
    against:'--against needs --compare and a valid earlier session identifier',
    compare:'--compare requires whole-workspace quality history; use --script qualityCheck or releasePreflight and optionally --session / --against',
    session:'Invalid session identifier',
    count:'Expected a positive integer for --last',
    order:'Expected directory, last, mean, min or max for --sort'
};
const moduleSelectors:readonly HistoryOptions[]=[{module:''},{component:'x'},{project:'x'}];
const workspaceSelectors=[...moduleSelectors,{folder:''}];
const windowOptions=[{last:''},{sort:''}];

function rejectOptions(detail:HistoryDetail,base:HistoryOptions,conflicts:readonly HistoryOptions[],message:string):void{
    for(const conflict of conflicts){
        const options={...base,...conflict};
        assert.deepEqual(compileHistoryQuery(detail,options),{errors:[message]},JSON.stringify(options));
    }
}

test('operation git accepts folder and presentation options, rejects other operation modes and incompatible fields',()=>{
    rejectOptions('profile',{operation:'git'},[{operation:''},{operation:'other'},{timeline:true},{criticalPath:true},
        {successful:true},...windowOptions,...moduleSelectors],messages.operation);
    for(const detail of ['status','metrics'] as const)
        rejectOptions(detail,{operation:'git'},[{}],messages.operation);
    const options={operation:'git',folder:'src',full:true,json:true,successful:false,timeline:false,criticalPath:false,session,script:'check',invocation:'check'};
    assert.deepEqual(compileHistoryQuery('profile',options),{value:{selection:{module:undefined,component:undefined,project:undefined,folder:/src/},count:10,order:'directory'}});
});

test('timeline and critical path preserve different presentation rules and reject workspace selectors',()=>{
    rejectOptions('profile',{timeline:true},[{criticalPath:true},...windowOptions,...workspaceSelectors],messages.timeline);
    rejectOptions('profile',{criticalPath:true},[{full:true},...windowOptions,...workspaceSelectors],messages.criticalPath);
    for(const detail of ['status','metrics'] as const){
        rejectOptions(detail,{timeline:true},[{}],messages.timeline);
        rejectOptions(detail,{criticalPath:true},[{}],messages.criticalPath);
    }
    const shared={script:'compile',session,invocation:'check',successful:true,json:true};
    for(const options of [{...shared,timeline:true,full:true},{...shared,criticalPath:true,full:false}])
        assert.deepEqual(compileHistoryQuery('profile',options),{value:{selection:{module:undefined,component:undefined,project:undefined,folder:undefined},count:10,order:'directory'}});
});

test('comparison accepts only whole-workspace quality history and requires a valid earlier session',()=>{
    rejectOptions('metrics',{compare:true},[{script:''},{script:'test'},{invocation:''},...workspaceSelectors],messages.compare);
    for(const detail of ['status','profile'] as const)
        rejectOptions(detail,{compare:true},[{}],messages.compare);
    rejectOptions('metrics',{against:session},[{}, {compare:false}],messages.against);
    rejectOptions('metrics',{compare:true},[{against:''},{against:'invalid/session'}],messages.against);
    for(const options of [{compare:true},{compare:true,script:'qualityCheck',against:session},{compare:true,script:'releasePreflight',session,against:'1'}])
        assert.deepEqual(compileHistoryQuery('metrics',options),{value:{selection:{module:undefined,component:undefined,project:undefined,folder:undefined},count:10,order:'directory'}});
});

test('profile defaults, explicit sort orders and positive safe integer counts preserve the compiled selection',()=>{
    const options={module:'^@laoban/',component:'cli',project:'example',folder:'src',session};
    const selection={module:/^@laoban\//,component:/cli/,project:/example/,folder:/src/};
    assert.deepEqual(compileHistoryQuery('profile',options),{value:{selection,count:10,order:'directory'}});
    for(const sort of ['directory','last','mean','min','max'])
        for(const last of ['1','001','9007199254740991'])
            assert.deepEqual(compileHistoryQuery('profile',{...options,sort,last}),{value:{selection,count:Number(last),order:sort}});
    rejectOptions('profile',{},['','0','-1','+1','1.2','1e2',' 1','9007199254740992'].map(last=>({last})),messages.count);
    rejectOptions('profile',{},[{sort:''},{sort:'unknown'}],messages.order);
    // These profile-only parameters were historically ignored in non-profile queries.
    for(const detail of ['status','metrics'] as const)
        assert.deepEqual(compileHistoryQuery(detail,{...options,last:'invalid',sort:'invalid'}),{value:{selection,count:10,order:'directory'}});
});

test('validation order is mode, selectors (all errors), session, count, then order',()=>{
    const invalid={module:'[',component:'(',session:'bad',last:'0',sort:'bad'};
    const cases:readonly [HistoryDetail,HistoryOptions,string][]=[
        ['profile',{...invalid,operation:'bad',timeline:true,criticalPath:true,compare:true,against:'bad'},messages.operation],
        ['profile',{...invalid,timeline:true,criticalPath:true,compare:true,against:'bad'},messages.timeline],
        ['profile',{...invalid,criticalPath:true,compare:true,against:'bad'},messages.criticalPath],
        ['profile',{...invalid,compare:true,against:'bad'},messages.against],
        ['profile',{...invalid,compare:true},messages.compare],
        ['profile',{session:'bad',last:'0',sort:'bad'},messages.session],
        ['profile',{session,last:'0',sort:'bad'},messages.count],
        ['profile',{session,last:'1',sort:'bad'},messages.order]
    ];
    for(const [detail,options,message] of cases)
        assert.deepEqual(compileHistoryQuery(detail,options),{errors:[message]});
    const expected=compileSelection(invalid);
    assert.ok('errors' in expected);
    assert.equal(expected.errors.length,2);
    assert.deepEqual(compileHistoryQuery('profile',invalid),expected);
});
