import {test} from 'node:test';
import assert from 'node:assert/strict';
import {valueOrThrow,value,errors} from '@laoban/errors';
import {compileSelection,ownedModules,parseModule} from '@laoban/module-discovery';
import type {OwnedModule} from '@laoban/module-discovery';
import {nativePathOperations} from '@laoban/filesystem-local';
import {profileDurationKey} from '@laoban/script-runner';
import type {Candidate,ScriptRequest} from '@laoban/script-runner';
import type {ProfileRecord,StatusRecord} from '@laoban/session';
import {compileInvocationRequest,recoveryInspectionSession} from '../src/invocation-request';
import type {ScriptOptions} from '../src/invocation-request';
import {resolveWorkspaceImpact} from '../src/workspace-preparation';
import {failedScriptsForSelection,retryModules,profileDurationsForSelection,validateVerificationExpansion} from '../src/script-expansion';

const normal={name:'test'},verify={name:'verifyPublish'};
const selectors=valueOrThrow(compileSelection({}));
const defaults={intent:{mode:'make',clean:false},override:undefined,selection:selectors,
    verification:false,requestedVersion:undefined,recoveryScript:undefined};

test('invocation compilation preserves named, ad-hoc, verification and recovery options',()=>{
    assert.deepEqual(compileInvocationRequest(normal,[],{}),value(defaults));
    assert.deepEqual(compileInvocationRequest({command:'file:pwd'},[],{build:true,workers:'3',module:'^a$',linksOrder:'reverse'}),
        value({...defaults,intent:{mode:'build',clean:false,linksOrder:'reverse'},override:3,selection:{...selectors,module:/^a$/}}));
    assert.deepEqual(compileInvocationRequest(verify,['1.2.3'],{full:true,json:true}),
        value({...defaults,verification:true,requestedVersion:'1.2.3'}));
    assert.deepEqual(compileInvocationRequest({name:'publishPackages'},[],{session:'old'}),
        value({...defaults,recoveryScript:'publishPackages'}));
    for(const plan of ['expanded','normalised','normalized'])
        assert.deepEqual(compileInvocationRequest(normal,[],{plan,json:true}),value(defaults));
    assert.deepEqual(compileInvocationRequest(normal,['not a version'],{dryRun:true,full:true}),value(defaults));
});

test('invocation diagnostic precedence is preserved through intent, worker and selectors',()=>{
    const cases:readonly [ScriptRequest,readonly string[],ScriptOptions,string][]=[
        [verify,['bad'],{plan:'wrong',dryRun:true,session:'old'},'Expected --plan expanded or normalised'],
        [verify,['bad'],{plan:'expanded',dryRun:true,session:'old'},'Choose one planning mode'],
        [verify,['bad'],{session:'old'},'--session is only for publishPackages or tagRelease recovery'],
        [verify,['bad'],{make:true,build:true,workers:'0'},'Invalid SemVer version: "bad"'],
        [normal,[],{full:true,json:true,make:true,build:true},'--full requires --dry-run'],
        [normal,[],{json:true,make:true,build:true},'--json requires a planning mode'],
        [normal,[],{make:true,build:true,workers:'0'},'Choose only one of --make, --build or --failing'],
        [{command:'file:pwd'},[],{failing:true,linksOrder:'bad'},'--links-order: expected forward, reverse or none'],
        [{command:'file:pwd'},[],{failing:true,workers:'0'},'--failing requires a named script'],
        [normal,[],{workers:'0',module:'['},'--workers requires a positive safe integer']
    ];
    for(const [request,args,options,message] of cases)
        assert.deepEqual(compileInvocationRequest(request,args,options),errors(message));
    const invalid={module:'[',project:'('};
    assert.deepEqual(compileInvocationRequest(normal,[],invalid),compileSelection(invalid));
});

test('publication recovery inspection validates separately from ordinary invocation',()=>{
    const publish={name:'publish'},session='2026-12-29-001-publish';
    assert.deepEqual(recoveryInspectionSession(publish,[],{recover:true,session}),value(session));
    for(const options of [{},{session:''},{session,dryRun:true},{session,plan:''},{session,generationalPlan:true},
        {session,worker:true},{session,json:true},{session,full:true},{session,failing:true}]){
        assert.deepEqual(recoveryInspectionSession(publish,[],options),
            errors('Use laoban publish --recover --session <original-session-id> for read-only recovery inspection.'));
    }
    assert.ok('errors' in recoveryInspectionSession(normal,[],{session}));
    assert.ok('errors' in recoveryInspectionSession(publish,['argument'],{session}));
});

const project={name:'project',directory:nativePathOperations.resolve('fixture'),description:null};
const members=(names:readonly string[],links:Readonly<Record<string,readonly string[]>>={}):OwnedModule[]=>ownedModules('root',project,
    names.map(name=>valueOrThrow(parseModule('modules/'+name+'/module.laoban.yaml',{name,links:[...links[name]??[]]}))));
test('make impact retains downstream closure and invalid graphs fall open to full selection',()=>{
    const changed={kind:'paths' as const,baseline:'working-tree' as const,paths:['modules/a/src.ts']};
    const impact=valueOrThrow(resolveWorkspaceImpact(nativePathOperations,project.directory,members(['a','b','c'],{b:['a']}),changed));
    assert.deepEqual(impact,{changed:['a'],affected:['a','b'],reason:'working-tree'});
    const fallback=valueOrThrow(resolveWorkspaceImpact(nativePathOperations,project.directory,members(['a','b','c'],{c:['missing']}),changed));
    assert.equal(fallback.fullValidation,true);
    assert.deepEqual(fallback.affected,['a','b','c']);
    assert.equal(fallback.changed,null);
    assert.match(fallback.reason,/missing/);
});

const observation={schemaVersion:1 as const,session:'2026-12-29-001-check',instance:'x',invocation:'check',
    script:'test',step:2,directory:'.',finishedAt:'2026-12-29T01:00:00Z'};
const status=(module:string|null,script:string,succeeded:boolean,overrides:Partial<StatusRecord>={}):StatusRecord=>({
    ...observation,script,succeeded,exitCode:succeeded?0:1,errors:[],warnings:[],attribution:{project:project.name,module,component:null},...overrides
});
const candidate=(module:string|null,script:string,overrides:Partial<Candidate>={}):Candidate=>({
    id:JSON.stringify([module,script]),rootScript:'check',path:[{script,step:2}],group:1,step:2,singleton:false,linksOrder:false,
    target:{module,scope:module===null?'workspace':'module'},members:module===null?['a','b','c']:[module],
    action:{kind:'ready',executor:'shell',command:'test',directory:'.',status:true,stopOnError:true},...overrides
});
test('failed expansion selects latest attributed failures matching ready leaf candidates only',()=>{
    const selected=members(['a','b','c','d']);
    const failed=failedScriptsForSelection([
        status('a','test',false),status('a','compile',false),status('b','test',false),
        status('b','test',true,{session:'2026-12-29-002-test',invocation:'test',finishedAt:'2026-12-29T02:00:00Z'}),
        status('c','compile',false),status('d','test',false),status('removed','test',false),status(null,'test',false),
        status('b','compile',false,{attribution:{project:'other',module:'b',component:null}})
    ],selected);
    assert.deepEqual(failed,new Map([['a',new Set(['compile','test'])],['c',new Set(['compile'])],['d',new Set(['test'])]]));
    const retry=retryModules({edges:[],candidates:[candidate(null,'test'),candidate('c','compile'),
        candidate('d','test',{action:{kind:'skipped',reason:'unaffected',reference:false}})]},failed);
    assert.deepEqual([...retry],['a','c']);
    assert.equal(failed.get('d')?.has('test'),true);
    assert.deepEqual(retryModules({edges:[],candidates:[]},failed),new Set());
});

test('profile estimates reuse owner, leaf script and step identity without workspace totals',()=>{
    const record=(module:string|null,ms:number,overrides:Partial<ProfileRecord>={}):ProfileRecord=>({
        ...observation,durationNs:ms*1e6,attribution:{project:project.name,module,component:null},...overrides
    });
    const history=[record('a',200),record('a',400),record('a',700,{script:'compile',step:1}),record('b',800),
        record('b',9000,{attribution:{project:'other',module:'b',component:null}}),record(null,9000),record('removed',9000)];
    assert.deepEqual(profileDurationsForSelection(history,members(['a','b'])),new Map([
        [profileDurationKey('a','compile',1),700],[profileDurationKey('a','test',2),300],[profileDurationKey('b','test',2),800]
    ]));
    assert.deepEqual(profileDurationsForSelection(history,[]),new Map());
});

test('explicit registry version requires every ready candidate to query that exact version',()=>{
    const ready=candidate('a','verifyPublish',{action:{kind:'ready',executor:'npm-verify',
        command:'npm view "a@1.2.3" _id --json',directory:'.',stopOnError:true,status:false}});
    const wrong=candidate('b','verifyPublish');
    const skipped=candidate('c','verifyPublish',{action:{kind:'skipped',reason:'unaffected',reference:false}});
    assert.deepEqual(validateVerificationExpansion({edges:[],candidates:[ready,skipped]},'1.2.3'),value(undefined));
    assert.deepEqual(validateVerificationExpansion({edges:[],candidates:[wrong]},undefined),value(undefined));
    assert.ok('errors' in validateVerificationExpansion({edges:[],candidates:[ready,wrong]},'1.2.3'));
    assert.ok('errors' in validateVerificationExpansion({edges:[],candidates:[ready]},'2.0.0'));
});
