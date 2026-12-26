import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
import {test} from 'node:test'
import assert from 'node:assert/strict'
const {parseScriptFragments,parseGuard,compileGuard,evaluateGuard,evaluateGuardDecision,mergeScriptFragments,resolveScripts,validateScriptFragments,executorSyntax,standardExecutorSyntax}=require('../src/index');
const {valueOrThrow:ok}=require('@laoban/errors');
const {defaultFunctions}=require('@laoban/template');
const parse=v=>ok(parseScriptFragments('example.yaml',v))
const resolve=v=>ok(resolveScripts(standardExecutorSyntax,v))
const marker=s=>'$'+'{'+s+'}'
test('Haskell script authoring string/list/object; absence, false, null guard and empty deps survive',()=>{
    assert.deepEqual(parse({a:'echo a',b:['echo b'],c:{description:'C',status:false,guard:null,script:{command:'echo c',dependsOn:[]}}}),{
        a:{defaults:{},steps:[{command:'echo a',options:{}}]},b:{defaults:{},steps:[{command:'echo b',options:{}}]},
        c:{description:'C',defaults:{status:false,guard:{value:null}},steps:[{command:'echo c',options:{},dependsOn:[]}]}
    })
    for(const v of [null,false,{},[],{x:null},{x:{script:null}},{x:{description:' '}},{x:{status:null}},{x:{scope:'wrong'}},{x:{guard:{}}},{x:{script:{command:'x',dependsOn:[null]}}},{x:{bogus:1}}]){
        if(Array.isArray(v)||v===null||v===false||Object.keys(v).length)assert.ok(parseScriptFragments('bad',v).errors,JSON.stringify(v))
    }
})
test('expected fragment diagnostics retain their paths; unrelated exceptions escape unchanged',()=>{
    assert.deepEqual(parseGuard({},'custom').errors,['custom.value: required field missing']);
    assert.deepEqual(parseScriptFragments('example.yaml',{a:{scope:'wrong'}}).errors,
        ['example.yaml.scripts.a.scope: expected module or workspace']);
    for(const unexpected of [new Error('unexpected'),new SyntaxError('unexpected'),Object.assign(new Error('unexpected'),{name:'ParseFailure'})]){
        assert.throws(()=>parseGuard({get value(){throw unexpected;}}),e=>e===unexpected);
        assert.throws(()=>parseScriptFragments('example.yaml',{get a(){throw unexpected;}}),e=>e===unexpected);
    }
});
test('Haskell monoid laws: identity and associativity, last-present fields and ordered step append',()=>{
    const samples=[{},parse({x:{description:'X',status:true,script:'first'}}),parse({x:{status:false,guard:null,script:'second'},y:'y'}),parse({x:{description:'Later',script:[{command:'third',dependsOn:[]}]}})]
    for(const a of samples){assert.deepEqual(mergeScriptFragments(a,{}),a);assert.deepEqual(mergeScriptFragments({},a),a)
        for(const b of samples)for(const c of samples)assert.deepEqual(mergeScriptFragments(mergeScriptFragments(a,b),c),mergeScriptFragments(a,mergeScriptFragments(b,c)))}
    const merged=samples.reduce(mergeScriptFragments)
    assert.deepEqual(merged.x.steps.map(s=>s.command),['first','second','third']);assert.equal(merged.x.description,'Later');assert.equal(merged.x.defaults.status,false)
    const dangerous=parse(JSON.parse('{"__proto__":"echo hi","constructor":"echo bye"}'))
    assert.equal(mergeScriptFragments({},dangerous).__proto__.steps[0].command,'echo hi')
})
test('Haskell resolve action, named/implicit dependencies, scope, explicit overrides and final defaults',()=>{
    const fragment=parse({check:{description:'Check',linksOrder:true,status:true,script:[
        {command:'global:echo first',name:'first',scope:'module'},
        {command:'file:rmDir(dist)',name:'clean',dependsOn:[],status:false},
        {command:'script:compile',dependsOn:['first','first','clean']},'C:\\git\\tool.exe','echo https://example.org'
    ]}})
    const steps=resolve(fragment).check.steps
    assert.deepEqual(steps.map(s=>s.dependsOn),[[],[],[1,2],[1,2,3],[1,2,3,4]])
    assert.deepEqual(steps[0].action,{scope:'module',executor:'shell',command:'echo first'})
    assert.deepEqual(steps[1].action,{scope:'module',executor:'file',command:'rmDir(dist)'})
    assert.deepEqual(steps[2].action,{script:'compile'})
    assert.deepEqual(steps[3].action,{scope:'module',executor:'shell',command:'C:\\git\\tool.exe'})
    assert.equal(steps[4].action.command,'echo https://example.org')
    assert.deepEqual(steps[1].policy,{guard:{value:true},osGuard:null,directory:null,linksOrder:true,make:false,stopOnError:true,singleton:null,status:false})
    const syntax=ok(executorSyntax(['http']));assert.deepEqual(ok(resolveScripts(syntax,parse({x:{description:'x',script:'http:GET /'}}))).x.steps[0].action,{scope:'module',executor:'http',command:'GET /'})
    for(const name of ['script','global','C','a','Bad','x:y'])assert.ok(executorSyntax([name]).errors)
})
test('Haskell validation checks partial scripts but resolves missing requirements only after merge',()=>{
    const partial=parse({x:{script:{command:'echo',dependsOn:['other']}}})
    ok(validateScriptFragments(standardExecutorSyntax,partial));assert.match(resolveScripts(standardExecutorSyntax,partial).errors[0],/description/)
    const merged=mergeScriptFragments(parse({x:{description:'X',script:{command:'echo other',name:'other'}}}),partial)
    assert.deepEqual(resolve(merged).x.steps[1].dependsOn,[1])
    for(const script of ['file: ',{command:'script:child',scope:'module'},[{command:'echo',name:'a'},{command:'echo',name:'a'}]])assert.ok(validateScriptFragments(standardExecutorSyntax,parse({x:{script}})).errors)
    for(const script of [[],{command:'echo',dependsOn:['unknown']},{command:'echo',name:'a',dependsOn:['a']},[{command:'echo',name:'a',dependsOn:['b']},{command:'echo',name:'b',dependsOn:['a']}]])assert.ok(resolveScripts(standardExecutorSyntax,parse({x:{description:'x',script}})).errors)
})
test('Haskell guard truthiness, native equality, fallback and diagnostic reasons',()=>{
    const v=marker('v')
    for(const [native,expected] of [[null,false],[false,false],[0,false],['',false],[[],true],[{},true],[-1,true],['false',true]])assert.equal(ok(evaluateGuard({v:native},{value:v})),expected)
    for(const [d,g,expected] of [[{}, {},false],[{}, {default:true},true],[{v:false},{default:true},false],[{v:null},{default:true},false],[{}, {equals:null},false],[{}, {default:null,equals:null},true],[{v:1},{equals:'1'},false],[{v:false},{equals:false},true],[{v:{a:true}},{equals:{a:true}},true]])assert.equal(ok(evaluateGuard(d,{value:v,...g})),expected)
    assert.equal(ok(evaluateGuardDecision({}, {value:v})), 'missing')
    assert.equal(ok(evaluateGuardDecision({v:false}, {value:v,default:true})), 'rejected')
    assert.equal(ok(evaluateGuardDecision({}, {value:v,default:false})), 'default-rejected')
    assert.equal(ok(evaluateGuardDecision({v:true}, {value:v,equals:false})), 'equality-rejected')
    assert.equal(ok(evaluateGuardDecision({}, {value:v,default:true,equals:false})), 'default-equality-rejected')
    const registry=new Map(defaultFunctions);registry.set('fail',()=>({value:()=>({errors:['boom']})}))
    assert.deepEqual(ok(compileGuard({value:marker('v|fail'),default:true},registry))({}),{errors:['boom']})
    assert.ok(compileGuard({value:marker('v|unknown')}).errors)
    assert.ok(parseGuard({equals:false}).errors)
})

test('result definitions accept one or many and reject invalid scope, extractors and paths',()=>{
    const result={scope:'modules',file:'report.txt',clean:{file:'report.txt'},extractor:'grep',extract:{status:{pattern:'error',operation:'none'}}};
    const parse=(result,command='global:compile')=>parseScriptFragments('fixture',{compile:{description:'compile',script:{command,result}}});
    const single=parse(result),many=parse([result,{scope:'workspace',source:'execution'}]);
    assert.ok('value' in single);assert.ok('value' in many);
    for(const invalid of [{...result,file:'../other.txt'},{...result,clean:{file:'old.txt'}},{...result,extractor:'unknown'},{...result,extract:{status:{pattern:'[',operation:'none'}}}])
        assert.ok('errors' in parse(invalid));
});

test('JSON result extraction accepts jq queries and rejects invalid shape or syntax',()=>{
    const result={scope:'modules',file:'test-results.json',extractor:'jq',extract:'{status: .success}',optional:true};
    const parse=result=>parseScriptFragments('fixture',{test:{script:{command:'global:pnpm test',result}}});
    assert.ok('value' in parse(result));
    assert.ok('value' in parse({...result,extract:'${testReportQuery}'}));
    for(const invalid of [{extract:'{'},{extract:{}},{extract:''},{optional:'true'}])
        assert.ok('errors' in parse({...result,...invalid}));
});

test('linksOrder supports reverse defaults, per-step overrides and strict validation',()=>{
    const base=parse({x:{description:'X',linksOrder:'reverse',script:['one',{command:'two',linksOrder:false},{command:'three',linksOrder:true}]}});
    assert.deepEqual(resolve(base).x.steps.map(s=>s.policy.linksOrder),['reverse',false,true]);
    const later=parse({x:{linksOrder:false,script:{command:'four',linksOrder:'reverse'}}});
    assert.deepEqual(resolve(mergeScriptFragments(base,later)).x.steps.map(s=>s.policy.linksOrder),[false,false,true,'reverse']);
    for(const linksOrder of [null,0,'true','forward','backwards',{}]){
        for(const script of [{linksOrder,script:'one'},{script:{command:'one',linksOrder}}])
            assert.match(parseScriptFragments('bad',{x:script}).errors.join(' '),/linksOrder.*expected boolean or reverse/);
    }
});

test('workspace selection is typed authoring configuration, inherited and overridable only on workspace commands',()=>{
    const selector=marker("workspaceModules|map('${item.name}')");
    const override=marker("workspaceModules|filter('${item.module.test|default(true)}')|map('${item.name}')");
    const fragments=parse({x:{description:'x',selectModules:selector,script:[{command:'global:first'},{command:'global:second',selectModules:override}]}});
    ok(validateScriptFragments(standardExecutorSyntax,fragments));
    assert.deepEqual(resolve(fragments).x.steps.map(s=>s.policy.selectModules),[selector,override]);
    for(const invalid of [false,[],{},null,' '])assert.ok(parseScriptFragments('bad',{x:{selectModules:invalid}}).errors);
    for(const command of ['echo x','file:rmDir(x)','script:x']){
        const bad=resolveScripts(standardExecutorSyntax,parse({x:{description:'x',script:{command,selectModules:selector}}}));
        assert.match(bad.errors[0],/selectModules: requires a workspace command/);
    }
    const malformed=parse({x:{description:'x',script:{command:'global:x',selectModules:marker('workspaceModules|notAFunction')}}});
    assert.match(validateScriptFragments(standardExecutorSyntax,malformed).errors[0],/selectModules/);
});

test('profile partition accepts configurable nonnegative slow runner limits and carries them through resolution',()=>{
    const policy={slowFactor:4,minimumMs:5000};
    const withLimit=maxSlowRunners=>({...policy,maxSlowRunners});
    const script=profilePartition=>({test:{description:'test',script:{command:'global:echo',profilePartition}}});
    assert.deepEqual(resolve(parse(script(policy))).test.steps[0].policy.profilePartition,policy);
    for(const limit of [0,1,2,3,Number.MAX_SAFE_INTEGER]){
        const configured=withLimit(limit);
        assert.deepEqual(resolve(parse(script(configured))).test.steps[0].policy.profilePartition,configured);
    }
    for(const invalid of [-1,1.5,'2',null,true,[],{},NaN,Infinity,Number.MAX_SAFE_INTEGER+1]){
        const result=parseScriptFragments('example.yaml',script(withLimit(invalid)));
        assert.deepEqual(result.errors,['example.yaml.scripts.test.script[0].profilePartition.maxSlowRunners: expected nonnegative integer']);
    }
    const inherited=resolve(parse({test:{description:'test',profilePartition:withLimit(3),script:[
        'global:echo',{command:'global:echo',profilePartition:withLimit(0)}
    ]}})).test.steps;
    assert.deepEqual(inherited.map(s=>s.policy.profilePartition),[withLimit(3),withLimit(0)]);
});

test('native links order is an explicit directional capability of partitionable workspace commands',()=>{
    const script={description:'native',commandPartition:true,linksOrder:true,nativeLinksOrder:true,script:[
        'global:one',{command:'global:two',nativeLinksOrder:false},{command:'global:three',nativeLinksOrder:'reverse'}
    ]};
    assert.deepEqual(resolve(parse({x:script})).x.steps.map(s=>s.policy.nativeLinksOrder),[true,false,'reverse']);
    for(const nativeLinksOrder of [null,'forward',{},1])assert.ok(parseScriptFragments('bad',{x:{...script,nativeLinksOrder}}).errors);
    for(const command of ['echo x','script:y','global:one']){
        const bad=resolveScripts(standardExecutorSyntax,parse({x:{description:'bad',script:{command,nativeLinksOrder:true,commandPartition:command!=='global:one'}}}));
        assert.ok(bad.errors);
    }
});

test('requiresInit is script-level, defaults to false and can be overridden by a later contribution',()=>{
    const base=parse({check:{description:'Check',requiresInit:true,script:'global:check'}});
    assert.equal(resolve(base).check.requiresInit,true);
    assert.equal(resolve(mergeScriptFragments(base,parse({check:{description:'Later'}}))).check.requiresInit,true);
    assert.equal(resolve(mergeScriptFragments(base,parse({check:{requiresInit:false}}))).check.requiresInit,false);
    assert.equal(resolve(parse({check:{description:'Check',script:'global:check'}})).check.requiresInit,false);
    for(const requiresInit of ['true',null,1])
        assert.match(parseScriptFragments('fixture',{check:{requiresInit}}).errors[0],/requiresInit: expected boolean/);
    assert.match(parseScriptFragments('fixture',{check:{script:{command:'check',requiresInit:true}}}).errors[0],/requiresInit: unknown/);
});
