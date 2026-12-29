import {test} from 'node:test';
import assert from 'node:assert/strict';
import {valueOrThrow} from '@laoban/errors';
import {nativePathOperations as paths} from '@laoban/filesystem-local';
import {ownedModules,parseModule,normalPath} from '@laoban/module-discovery';
import {candidateGraph,edge,normaliseExecutionPlan} from '@laoban/script-runner';
import type {Candidate,ReadyCandidate,PlannedReport,InvocationIntent} from '@laoban/script-runner';
import type {Session,SessionLogPaths} from '@laoban/session';
import {expandedPlanText,instanceLogPath,orderedBatches,planDocumentFactory,previewPlanLines,showCandidate} from '../src/plan-presentation';
import {observationTargets} from '../src/observation-identity';
import {validationIdentity} from '../src/validation-identity';

const root=paths.resolve('workspace'),fallback={name:'root',directory:root,description:null};
const child={name:'child',directory:paths.join(root,'child'),description:null};
const members=[...ownedModules('child',child,[valueOrThrow(parseModule('a/module.laoban.yaml',{name:'a',component:'cli'}))]),
    ...ownedModules('root',fallback,[valueOrThrow(parseModule('b/module.laoban.yaml',{name:'b',component:'execution'}))])];
const absolute=(relative:string)=>paths.join(root,relative);
const displayDirectory=(path:string)=>{const rel=paths.relative(root,path);return normalPath(paths,paths.isAbsolute(rel)?path:rel||'.');};
const show=showCandidate(displayDirectory);
const candidate=(module:string,directory:string):ReadyCandidate=>({
    id:module,group:1,rootScript:'check',path:[{script:'test',step:2}],step:1,target:{scope:'module',module},
    members:[module],singleton:false,linksOrder:false,action:{kind:'ready',executor:'shell',command:'pnpm test',directory:absolute(directory),stopOnError:true,status:true}
});
const a=candidate('a','child/a'),b=candidate('b','b');
const skipped:Candidate={...a,id:'skip',step:2,action:{kind:'skipped',reason:'unaffected',reference:true}};
const selection={options:{mode:'make',clean:false} satisfies InvocationIntent,impact:{changed:null,affected:['a','b'],reason:'fixture'}};
const session:Session={id:'session',invocationId:'nested',rootCommand:'publish',event:async()=>{}};
const logPaths:SessionLogPaths={portableComponent:s=>s,readableLogComponent:s=>s,
    legacyInstanceLogPath:()=>{throw Error('unexpected legacy log path');},
    instanceLogPath:(id,module,project,label)=>JSON.stringify([id,module,project,label]),
    sessionLogPath:(s,path)=>s.invocationId+'/'+path};

test('expanded presentation preserves skipped nodes, ordered edges and JSON shape',()=>{
    const graph=valueOrThrow(candidateGraph(paths,{candidates:[skipped,b,a],edges:[edge('skip','a','link')]}));
    const json=expandedPlanText(graph,selection,true,show);
    assert.deepEqual(JSON.parse(json),{...selection,nodes:[a,b,skipped],edges:[{from:'skip',to:'a',reasons:['link']}]});
    assert.equal(expandedPlanText(graph,selection,false,show),
        'a child/a> pnpm test\nb b> pnpm test\nskip skip [skipped: unaffected]\nskip depends on a (link)\n');
});

test('normalised document keeps ordered generations, skipped commands and invocation-specific log paths',()=>{
    const plan=valueOrThrow(normaliseExecutionPlan(paths,{candidates:[b,a,skipped],edges:[]},true));
    const batches=orderedBatches(plan),base=instanceLogPath(logPaths,members,fallback);
    const make=planDocumentFactory(plan,batches,selection,base,logPaths);
    const doc=make();
    assert.deepEqual(doc.generations,[['a','b']]);
    assert.deepEqual(doc.skipped,[skipped]);
    assert.deepEqual(doc.nodes,[{...a,logPath:base(a)},{...b,logPath:base(b)}]);
    assert.equal(base(a),JSON.stringify(['a','a','child',{script:'test',step:1,group:1}]));
    assert.deepEqual(make(session).nodes,doc.nodes.map(n=>({...n,logPath:'nested/'+n.logPath})));
    assert.deepEqual(previewPlanLines(doc,batches,{json:true,dryRun:true},show),[JSON.stringify(doc)+'\n']);
    assert.deepEqual(previewPlanLines(doc,batches,{plan:'normalised'},show),['a child/a> pnpm test\nb b> pnpm test\n']);
    assert.deepEqual(previewPlanLines(doc,batches,{dryRun:true},show),['2 modules> pnpm test\n']);
    assert.deepEqual(previewPlanLines(doc,batches,{dryRun:true,full:true},show),['child/a> pnpm test\n','b> pnpm test\n']);
    assert.deepEqual(previewPlanLines(doc,batches,{generationalPlan:true},show),['Generation 1\n','child/a> pnpm test\n','b> pnpm test\n']);
});

const report:PlannedReport={index:2,module:'a',directory:absolute('child/a'),definition:{scope:'modules',file:'test-results.json',extractor:'jq',extract:'{status: .success}',archive:'.laoban/results/a.json'}};
const workspace:ReadyCandidate={...a,id:'workspace',target:{scope:'workspace',module:null},members:['b','a'],action:{...a.action,directory:root,reports:[report]}};
const digest=(data:string)=>data;
const context={paths,root,members,fallbackProject:fallback,displayDirectory,session,check:true,digest};

test('nested workspace execution and module report have distinct immutable identities and producer attribution',()=>{
    const {identity,reports,ownerDirectory}=observationTargets(context,workspace,'nested.log');
    const instance=JSON.stringify(['nested','workspace']);
    assert.deepEqual(identity,{command:'pnpm test',checkDefinition:validationIdentity(workspace,displayDirectory,digest),
        session:'session',instance,invocation:'publish',invocationId:'nested',logPath:'nested.log',script:'test',step:1,directory:'.',
        attribution:{project:'child',module:null,component:null}});
    assert.equal(ownerDirectory,'child');
    assert.deepEqual(reports,[{definition:report.definition,directory:report.directory,ownerDirectory:'child/a',archiveRoot:root,
        identity:{...identity,checkDefinition:validationIdentity(workspace,displayDirectory,digest,report),
            instance:JSON.stringify([instance,'report',2,'a']),directory:'child/a',attribution:{project:'child',module:'a',component:'cli'},
            reportSource:{instance,project:'child',module:null,file:'test-results.json',archive:'.laoban/results/a.json'}}}]);
});

test('module command outside workspace retains absolute identity, with no check-only fields for ordinary execution',()=>{
    const outside=paths.resolve(root,'..','outside'),plainSession:Session={id:'ordinary',event:async()=>{}};
    const {archive,...definition}=report.definition;
    const r={...report,module:null,definition,directory:outside};
    const command={...b,path:[],action:{...b.action,directory:outside,reports:[r]}};
    const result=observationTargets({...context,session:plainSession,check:false,digest:undefined},command,'command.log');
    assert.deepEqual(result.identity,{session:'ordinary',instance:'b',invocation:'check',logPath:'command.log',script:'check',step:1,
        directory:normalPath(paths,outside),attribution:{project:'root',module:'b',component:'execution'}});
    assert.equal(result.ownerDirectory,'b');
    assert.deepEqual(result.reports[0]?.identity.reportSource,{instance:'b',project:'root',module:'b',file:'test-results.json'});
    assert.equal(result.reports[0]?.identity.directory,'../outside');
    assert.deepEqual(result.reports[0]?.identity.attribution,{project:'root',module:null,component:null});
});

test('check without digest keeps command, and unmatched workspace membership uses fallback project',()=>{
    const c={...workspace,members:[]};
    const {identity,ownerDirectory}=observationTargets({...context,digest:undefined},c,'log');
    assert.equal(identity.command,'pnpm test');
    assert.equal('checkDefinition' in identity,false);
    assert.deepEqual(identity.attribution,{project:'root',module:null,component:null});
    assert.equal(ownerDirectory,'.');
    assert.equal(instanceLogPath(logPaths,members,fallback)(workspace),JSON.stringify(['workspace',null,'child',{script:'test',step:1,group:1}]));
});
