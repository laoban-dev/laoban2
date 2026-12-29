import {test} from 'node:test';
import assert from 'node:assert/strict';
import {decodeStatus,decodeProfile} from '../src/observation';

const common={schemaVersion:1,session:'2026-12-29-001-CHECK',instance:'instance',invocation:'check',
    script:'compile',step:1,directory:'.',finishedAt:'2026-12-29T10:00:00.123456Z'} as const;
const status={succeeded:true,exitCode:0,errors:[],warnings:[]};
const profile={durationNs:42};
const attribution={project:'@test/project',module:null,component:null};
const reportSource={instance:'producer',project:'@test/project',module:null,file:'report.json',archive:'archive.zip',retained:true};

function rejectCommon(patch:Record<string,unknown>,message:string):void{
    assert.deepEqual(decodeStatus({...common,...status,...patch}),{errors:[message]});
    assert.deepEqual(decodeProfile({...common,...profile,...patch}),{errors:[message]});
}

test('both decoders retain legacy observations, omit absent fields and normalise only attribution',()=>{
    for(const raw of [{},{attribution:null},{attribution:undefined},{invocationId:undefined,logPath:undefined,workspaceStep:undefined,reportSource:undefined,command:undefined,checkDefinition:undefined}]){
        assert.deepEqual(decodeStatus({...common,...raw,...status,unknown:'ignored'}),{value:{...common,...status}});
        assert.deepEqual(decodeProfile({...common,...raw,...profile,unknown:'ignored'}),{value:{...common,...profile}});
    }
    const partial={project:'@test/project',extra:'ignored'};
    assert.deepEqual(decodeStatus({...common,...status,attribution:partial}),{value:{...common,...status,attribution}});
    assert.deepEqual(decodeProfile({...common,...profile,attribution:{...partial,module:'a'}}),
        {value:{...common,...profile,attribution:{...attribution,module:'a'}}});
});

test('both decoders retain modern invocation, check definition, log and report evidence',()=>{
    for(const version of [1,2]){
        const modern={...common,attribution,invocationId:'001-check',checkDefinition:'v'+version+':'+('a'.repeat(64)),
            command:'pnpm test',logPath:'logs/project-@test_project/compile-step-001.log',reportSource};
        assert.deepEqual(decodeStatus({...modern,...status}),{value:{...modern,...status}});
        assert.deepEqual(decodeProfile({...modern,...profile}),{value:{...modern,...profile}});
    }
    const producer={...common,workspaceStep:'step',attribution};
    assert.deepEqual(decodeProfile({...producer,...profile,startedNs:0}),{value:{...producer,...profile,startedNs:0}});
    assert.deepEqual(decodeStatus({...producer,...status}),{value:{...producer,...status}});
});

test('common object and schema errors precede field validation',()=>{
    for(const invalid of [null,undefined,[],3,'record']){
        assert.deepEqual(decodeStatus(invalid),{errors:['Expected observation object']});
        assert.deepEqual(decodeProfile(invalid),{errors:['Expected observation object']});
    }
    for(const schemaVersion of [undefined,null,0,2,'1'])
        rejectCommon({schemaVersion,session:'invalid'},'Unsupported observation schemaVersion '+String(schemaVersion));
});

test('required identity and canonical UTC timestamp rules retain boundary behaviour',()=>{
    const invalid:readonly Record<string,unknown>[]=[
        {session:''},{session:'../bad'},{session:'a'},{session:'1'+('a'.repeat(100))},
        {instance:null},{invocation:2},{script:undefined},{directory:{}},
        ...[0,-1,1.2,Infinity,Number.MAX_SAFE_INTEGER+1,'1'].map(step=>({step})),
        ...['2026-02-30T00:00:00Z','2026-12-29T24:00:00Z','2026-12-29T10:00:00+00:00','2026-12-29','invalid',null].map(finishedAt=>({finishedAt}))
    ];
    for(const patch of invalid)rejectCommon(patch,'Invalid observation identity or finishedAt');
    const boundary={...common,session:'1'+('a'.repeat(99)),instance:'',invocation:'',script:'',directory:'',
        step:Number.MAX_SAFE_INTEGER,finishedAt:'2024-02-29T00:00:00Z'};
    assert.deepEqual(decodeStatus({...boundary,...status}),{value:{...boundary,...status}});
    assert.deepEqual(decodeProfile({...boundary,...profile}),{value:{...boundary,...profile}});
});

test('optional observation fields reject explicit malformed values and enforce workspace-step ownership',()=>{
    const groups:readonly [string,readonly Record<string,unknown>[]][]=[
        ['Invalid observation invocation ID',[{invocationId:''},{invocationId:'1-'},{invocationId:null}]],
        ['Invalid workspace step identity',[{workspaceStep:''},{workspaceStep:null},{workspaceStep:'step'},
            {workspaceStep:'step',attribution:{project:'x'}},{workspaceStep:'step',attribution:{...attribution,module:'a'}},
            {workspaceStep:'step',attribution,reportSource}]],
        ['Invalid check definition identity',[{checkDefinition:''},{checkDefinition:null},{checkDefinition:'v3:'+('a'.repeat(64))},
            {checkDefinition:'v1:'+('A'.repeat(64))}]],
        ['Invalid observation command',[{command:null},{command:1}]],
        ['Invalid observation log path',[{logPath:null},{logPath:'../x.log'},{logPath:'logs/module-x./x.log'},{logPath:'logs/module-x/x.log\n'}]],
        ['Invalid observation attribution',[{attribution:[]},{attribution:{module:'a'}},{attribution:{...attribution,module:1}},{attribution:{...attribution,component:false}}]],
        ['Invalid report source',[{reportSource:null},{reportSource:[]},{reportSource:{...reportSource,module:undefined}},
            {reportSource:{...reportSource,instance:null}},{reportSource:{...reportSource,project:false}},
            {reportSource:{...reportSource,file:1}},{reportSource:{...reportSource,archive:null}}]]
    ];
    for(const [message,patches] of groups)
        for(const patch of patches)rejectCommon(patch,message);
});

test('first common error wins before status or profile-specific validation',()=>{
    const ordered:readonly [Record<string,unknown>,string][]=[
        [{session:'bad'},'Invalid observation identity or finishedAt'],
        [{invocationId:'bad'},'Invalid observation invocation ID'],
        [{workspaceStep:'bad'},'Invalid workspace step identity'],
        [{checkDefinition:'bad'},'Invalid check definition identity'],
        [{command:null},'Invalid observation command'],
        [{logPath:'bad'},'Invalid observation log path'],
        [{attribution:{}},'Invalid observation attribution'],
        [{reportSource:{}},'Invalid report source']
    ];
    for(const [i,[,message]] of ordered.entries()){
        const patch=Object.assign({},...ordered.slice(i).map(([fields])=>fields));
        assert.deepEqual(decodeStatus({...common,...patch,succeeded:'bad'}),{errors:[message]});
        assert.deepEqual(decodeProfile({...common,...patch,durationNs:-1}),{errors:[message]});
    }
    assert.deepEqual(decodeStatus({...common,succeeded:'bad'}),{errors:['Invalid status outcome']});
    assert.deepEqual(decodeProfile({...common,durationNs:-1}),{errors:['Invalid profile durationNs (expected nonnegative safe integer)']});
});
