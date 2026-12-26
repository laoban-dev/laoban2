import {createRequire} from 'node:module';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import nativePaths,{resolve} from 'node:path';
import {isDeepStrictEqual} from 'node:util';
const require=createRequire(import.meta.url);
const {valueOrThrow:ok}=require('@laoban/errors');
const {parseScriptFragments,standardExecutorSyntax}=require('@laoban/script-config');
const {buildGraph,dependencyClosure}=require('@laoban/graph');
const {expandScriptComposition,wireModuleLinks,normaliseExecutionPlan,runExecutionPlan,profileDurationKey}=require('../src/index');
const root=resolve('fixture'),paths={...nativePaths,windowsIsAbsolute:nativePaths.win32.isAbsolute};
const orderGraph=(names,edges)=>ok(buildGraph(names.map(n=>[n,n]),edges.map(([a,b,k])=>[a,b,new Set(k??['links'])])));
const def=(order,options={})=>({description:'ordered work',script:{command:'global:tool ${validationModuleNames|join(",")}',commandPartition:true,linksOrder:order,guard:'${hasValidationModules}',...options}});
const member=(name,script,options={})=>({name,projectDirectory:root,directory:resolve(root,name),variables:{module:{enabled:true}},programVariables:{},
    contributionNames:['common'],scripts:ok(parseScriptFragments('fixture',{check:script})),syntax:standardExecutorSyntax,...options});
const setup=(names,edges,order,options={})=>{
    const graph=orderGraph(names,edges),opts={paths,platform:'linux',sameScriptData:isDeepStrictEqual,intent:{mode:'build',clean:false},
        moduleGraph:()=>({value:graph}),commandCapacity:(_executor,r)=>({value:r.command.length<=8}),projectModuleNames:new Map([[root,new Set(names)]]),...options};
    const members=names.map(n=>member(n,def(order)));
    const expand=(input=members)=>expandScriptComposition('check',input,opts);
    const plan=(input=members)=>ok(normaliseExecutionPlan(paths,wireModuleLinks(graph,ok(expand(input))),false));
    return {graph,opts,members,expand,plan};
};
const nodes=p=>[...p.graph.nodes.values()].filter(n=>n.target.scope==='workspace');
const batch=(p,name)=>nodes(p).find(n=>n.action.validationMembers.includes(name));
const depends=(p,a,b)=>dependencyClosure(p.graph,[batch(p,a).id]).has(batch(p,b).id);
const report={scope:'modules',file:'report.json',archive:'.laoban/results/${workspaceModuleOffset}/report.json',extractor:'jq',extract:'{}'};

test('forward and reverse ordering avoid artificial quotient cycles and preserve independent concurrency',()=>{
    const names=['a','b','c','d'],edges=[['a','d'],['c','b']];
    // Alphabetical chunks [a,b] and [c,d] would depend on each other.
    for(const order of [true,'reverse']){
        const f=setup(names,edges,order),p=f.plan();
        assert.deepEqual(nodes(p).map(n=>n.members).sort(),[['a','c'],['b','d']]);
        const first=p.generations[0].map(id=>p.graph.nodes.get(id).members);
        assert.deepEqual(first,order===true?[['b','d']]:[['a','c']]);
        assert.equal(depends(p,order===true?'a':'d',order===true?'d':'a'),true);
        assert.deepEqual(p.generations,f.plan([...f.members].reverse()).generations);
        // With singleton capacity, independent chains don't acquire a global layer barrier.
        const small=setup(names,edges,order,{commandCapacity:(_,r)=>({value:r.command.length<=6})}).plan();
        assert.equal(small.generations.length,2);
        assert.equal(depends(small,order===true?'a':'d',order===true?'b':'c'),false);
    }
});

test('all 64 four-vertex DAGs, both directions, profile and capacity partitions: each link is respected',()=>{
    const names=['a','b','c','d'],pairs=names.flatMap((n,i)=>names.slice(0,i).map(m=>[n,m]));
    for(let mask=0;mask<64;mask++)for(const order of [true,'reverse']){
        const edges=pairs.filter((_,i)=>mask&(1<<i)),f=setup(names,edges,order,{
            profileDurations:new Map(names.map((n,i)=>[profileDurationKey(n,'check',1),i===1?9000:100])),
            commandCapacity:(_,r)=>({value:r.command.length<=8})
        });
        const input=names.map(n=>member(n,def(order,{profilePartition:{slowFactor:4,minimumMs:5000},result:report}),
            {contributionNames:n==='c'?['other']:['common']}));
        const p=f.plan(input);
        assert.deepEqual(nodes(p).flatMap(n=>n.action.validationMembers).sort(),names);
        assert.deepEqual(nodes(p).flatMap(n=>n.action.reports.map(r=>r.module)).sort(),names);
        for(const [a,b] of edges){
            assert.notEqual(batch(p,a).id,batch(p,b).id);
            assert.ok(depends(p,...(order===true?[a,b]:[b,a])));
        }
        assert.ok(nodes(p).every(n=>n.action.command.length<=8));
    }
});

test('ordered workspace retries and make skip transparent modules; labels survive across missing or disabled members',()=>{
    const names=['a','b','c','d'],edges=[['d','c',['links']],['c','b',['devLinks']],['b','a',['links']]];
    for(const mode of ['make','failing'])for(const order of [true,'reverse']){
        const f=setup(names,edges,order,{intent:{mode,clean:false},impactedModules:new Set(['a','d'])});
        const input=names.map(n=>member(n,def(order,{result:report,selectModules:"${workspaceModules|filter('${item.module.enabled}')|map('${item.name}')}" }),
            {variables:{module:{enabled:n!=='c'}}}));
        const p=f.plan(input),source=order===true?'d':'a',target=order===true?'a':'d';
        assert.deepEqual(nodes(p).flatMap(n=>n.action.validationMembers).sort(),['a','d']);
        assert.deepEqual([...p.graph.outgoing.get(batch(p,source).id).get(batch(p,target).id)].sort(),['links:devLinks','links:links']);
        assert.deepEqual(p.skipped.flatMap(n=>n.members).sort(),['b','c']);
    }
});

test('ordering inherited at script level, overridable by step and CLI; profile-only and unordered legacy behaviour',()=>{
    const names=['a','b'],edges=[['b','a']];
    const base=setup(names,edges,true,{commandCapacity:()=>({value:true})});
    const script={description:'inherited',commandPartition:true,linksOrder:true,script:[
        {command:'global:tool ${validationModuleNames|join(",")}'},
        {command:'global:tool ${validationModuleNames|join(",")}',linksOrder:'reverse'},
        {command:'global:tool ${validationModuleNames|join(",")}',linksOrder:false}
    ]};
    const input=names.map(n=>member(n,script)),p=base.plan(input);
    assert.deepEqual(nodes(p).map(n=>[n.step,n.linksOrder,n.members]).sort((a,b)=>a[0]-b[0]),[
        [1,true,['a']],[1,true,['b']],[2,'reverse',['b']],[2,'reverse',['a']],[3,false,['a','b']]
    ]);
    for(const order of [false,'reverse',true]){
        const f=setup(names,edges,true,{intent:{mode:'build',clean:false,linksOrder:order},commandCapacity:()=>({value:true})});
        const p=f.plan(input);
        assert.ok(nodes(p).every(n=>n.linksOrder===order));
        assert.equal(nodes(p).length,order?6:3);
    }
    const profileOnly=names.map(n=>member(n,def(true,{commandPartition:false,profilePartition:{slowFactor:4,minimumMs:5000}})));
    assert.equal(nodes(base.plan(profileOnly)).length,2);
    const plain=names.map(n=>member(n,def(false,{commandPartition:false})));
    const legacy=setup(names,edges,true,{intent:{mode:'build',clean:false,linksOrder:'reverse'}});
    assert.equal(nodes(legacy.plan(plain)).length,1);
    assert.equal(nodes(legacy.plan(plain))[0].linksOrder,false);
});

test('ordered workspace cycles are diagnosed, disconnected cycles and skipped guards do not affect execution',()=>{
    const names=['a','b','c','d'],f=setup(names,[['a','b'],['b','a']],true);
    assert.match(f.expand().errors.join(' '),/circular dependency/);
    assert.equal(nodes(f.plan(f.members.filter(m=>m.name==='c'||m.name==='d'))).length,1);
    const make=setup(names,[['a','b'],['b','a']],true,{intent:{mode:'make',clean:false},impactedModules:new Set(['c','d'])});
    assert.deepEqual(nodes(make.plan()).flatMap(n=>n.action.validationMembers),['c','d']);
    assert.equal(nodes(f.plan(names.map(n=>member(n,def(true,{guard:false,command:'global:${missing}'}))))).length,0);
    const changed=setup(names,[['a','b']],true);
    assert.match(changed.expand(names.map(n=>member(n,def(true,{guard:'${allValidationModules}'})))).errors.join(' '),/changed step eligibility/);
});

test('hard partition failure releases linked descendants and independent producers in both directions',async()=>{
    const names=['a','b','c','d'],edges=[['a','d'],['c','b']];
    for(const order of [true,'reverse']){
        const p=setup(names,edges,order,{commandCapacity:(_,r)=>({value:r.command.length<=6})}).plan();
        const failed=order===true?'d':'a',seen=[];
        const result=ok(await runExecutionPlan(p,async node=>{
            const n=node.members[0];seen.push(n);return {value:{kind:'exited',code:n===failed?1:0}};
        },4));
        assert.equal(result.succeeded,false);
        assert.deepEqual(seen.sort(),names);
        assert.equal(result.results.filter(r=>r.kind==='blocked').length,0);
        assert.equal(result.results.filter(r=>r.kind==='failed').length,1);
    }
});

test('nested ordered partitions retain exact step frontiers including unaffected profile omissions',()=>{
    const names=['a','b','c','d'],edges=[['d','b',['peerLinks']],['b','a',['links']]];
    const f=setup(names,edges,true,{intent:{mode:'make',clean:false},impactedModules:new Set(['a','d']),
        profileDurations:new Map([['a',100],['b',100],['c',100],['d',9000]].map(([n,v])=>[profileDurationKey(n,'child',1),v]))});
    const scripts=ok(parseScriptFragments('fixture',{
        check:{description:'caller',script:['file:pwd','script:child','file:pwd']},
        child:def(true,{profilePartition:{slowFactor:4,minimumMs:5000},result:report})
    }));
    const p=f.plan(names.map(n=>({...member(n,def(true)),scripts})));
    assert.deepEqual(nodes(p).flatMap(n=>n.action.validationMembers).sort(),['a','d']);
    assert.deepEqual([...p.graph.outgoing.get(batch(p,'d').id).get(batch(p,'a').id)].sort(),['links:links','links:peerLinks']);
    const find=(step,n)=>[...p.graph.nodes.values()].find(c=>c.step===step&&c.target.module===n);
    for(const n of names){
        const before=find(1,n),after=find(3,n),own=batch(p,n);
        assert.ok(dependencyClosure(p.graph,[after.id]).has(before.id));
        if(own)assert.ok(p.graph.outgoing.get(after.id).has(own.id));
        else assert.ok(p.graph.outgoing.get(after.id).has(before.id));
    }
    assert.deepEqual(p.skipped.flatMap(n=>n.members).sort(),['b','c']);
});

test('270 modules with three dependency layers fit capacity and preserve every report and link in both directions',()=>{
    const names=Array.from({length:270},(_,i)=>'m'+String(i).padStart(3,'0'));
    const edges=names.slice(90).map((n,i)=>[n,names[i]]);
    for(const order of [true,'reverse']){
        const f=setup(names,edges,order,{commandCapacity:(_,r)=>({value:r.command.length<=80})});
        const p=f.plan(names.map(n=>member(n,def(order,{result:report}))));
        assert.ok(nodes(p).length>3);
        assert.deepEqual(nodes(p).flatMap(n=>n.action.validationMembers).sort(),names);
        assert.deepEqual(nodes(p).flatMap(n=>n.action.reports.map(r=>r.module)).sort(),names);
        assert.ok(nodes(p).every(n=>n.action.command.length<=80));
        for(const [a,b] of edges)assert.ok(depends(p,...(order===true?[a,b]:[b,a])));
    }
});

test('link wiring fails closed if a caller supplies an invalid ordered batch with an internal dependency',()=>{
    const names=['a','b'],f=setup(names,[['b','a']],false,{commandCapacity:()=>({value:true})});
    const exp=ok(f.expand()),candidate=exp.candidates[0];
    // Bypass partition planning deliberately; a malformed batch must never run.
    const invalid={...exp,candidates:[{...candidate,linksOrder:true}]};
    assert.match(normaliseExecutionPlan(paths,wireModuleLinks(f.graph,invalid)).errors.join(' '),/circular dependency/);
});

test('native ordering is delegated only for a fitting single compatible command and matching direction',()=>{
    const names=['a','b','c','d'],edges=[['b','a'],['c','b'],['d','c']];
    const input=names.map(n=>member(n,def(true,{nativeLinksOrder:true,result:report})));
    const large=setup(names,edges,true,{commandCapacity:()=>({value:true})});
    const delegated=large.plan(input);
    assert.equal(nodes(delegated).length,1);
    assert.equal(nodes(delegated)[0].nativeLinksOrder,true);
    assert.equal(nodes(delegated)[0].exactLinksSelection,true);
    assert.deepEqual(nodes(delegated)[0].action.reports.map(r=>r.module),names);
    assert.equal(delegated.generations.length,1);
    const nativeReverse=large.plan(names.map(n=>member(n,def('reverse',{nativeLinksOrder:'reverse'}))));
    assert.equal(nodes(nativeReverse).length,1);
    assert.equal(nodes(nativeReverse)[0].nativeLinksOrder,'reverse');
    const small=setup(names,edges,true,{commandCapacity:(_,r)=>({value:r.command.length<=6})}).plan(input);
    assert.equal(nodes(small).length,4);
    assert.ok(nodes(small).every(n=>n.nativeLinksOrder===undefined&&n.exactLinksSelection));
    assert.ok(depends(small,'d','a'));
    const reverse=setup(names,edges,true,{intent:{mode:'build',clean:false,linksOrder:'reverse'},commandCapacity:()=>({value:true})}).plan(input);
    assert.equal(nodes(reverse).length,4);
    assert.ok(nodes(reverse).every(n=>!n.nativeLinksOrder&&!n.exactLinksSelection));
    assert.ok(depends(reverse,'a','d'));
    const incompatible=large.plan(input.map(n=>n.name==='b'?{...n,contributionNames:['other']}:n));
    assert.equal(nodes(incompatible).length,4);
    assert.ok(nodes(incompatible).every(n=>!n.nativeLinksOrder));
    assert.ok(depends(incompatible,'d','a'));
    const profiled=setup(names,edges,true,{commandCapacity:()=>({value:true}),profileDurations:new Map(names.map(n=>[profileDurationKey(n,'check',1),n==='c'?9000:100]))});
    const p=profiled.plan(names.map(n=>member(n,def(true,{nativeLinksOrder:true,profilePartition:{slowFactor:4,minimumMs:5000}}))));
    assert.equal(nodes(p).length,4);
    assert.ok(nodes(p).every(n=>!n.nativeLinksOrder));
    assert.ok(depends(p,'d','a'));
    const cycle=setup(names,[...edges,['a','d']],true,{commandCapacity:()=>({value:true})});
    assert.match(cycle.expand(input).errors.join(' '),/circular dependency/);
});

test('hard failures in ordered partitions release every batch, then block all consumers without synthetic reports',async()=>{
    const names=['a','b','c','d'],edges=[['b','a'],['c','b'],['d','c']];
    for(const order of [true,'reverse'])for(const reduce of [false,true]){
        const f=setup(names,edges,order,{commandCapacity:(_,r)=>({value:r.command.length<=6})});
        const input=names.map(n=>member(n,{description:'partition barrier',script:[
            {...def(order).script,result:report},
            {command:'file:next'}
        ]}));
        const p=ok(normaliseExecutionPlan(paths,wireModuleLinks(f.graph,ok(f.expand(input))),reduce));
        const expected=order===true?names:[...names].reverse();
        const started=[],reports=[];
        const run=await runExecutionPlan(p,async n=>{
            assert.equal(n.step,1,'no downstream invocation after the barrier fails');
            assert.equal(n.action.stopOnError,true,'authored policy remains visible to the visitor');
            started.push(n.members[0]);
            reports.push(...n.action.reports.map(r=>r.module));
            return n.members.includes('b')?{errors:['executor error'],warnings:['executor warning']}:
                {value:{kind:'exited',code:n.members.includes('d')?0:1}};
        },4);
        assert.deepEqual(started,expected);
        assert.deepEqual(reports,expected);
        const barriers=[...p.schedule.nodes].filter(([,n])=>n.kind==='aggregateOutcome');
        assert.equal(barriers.length,1);
        assert.equal(barriers[0][1].partitions.length,4);
        assert.equal(p.graph.nodes.has(barriers[0][0]),false);
        assert.equal(ok(run).succeeded,false);
        assert.deepEqual(run.warnings,['executor warning']);
        const results=ok(run).results;
        assert.equal(results.length,8);
        const failures=results.filter(r=>r.kind==='failed');
        assert.equal(failures.length,3);
        assert.equal(results.filter(r=>r.kind==='success').length,1);
        const blocked=results.filter(r=>r.kind==='blocked');
        assert.equal(blocked.length,4);
        for(const r of blocked)assert.deepEqual([...r.prerequisites].sort(),failures.map(r=>r.id).sort());
    }
});

test('partition barrier waits for all parallel batches, respects soft failures, and is transparent on success',async()=>{
    const names=['a','b','c'],f=setup(names,[],false,{commandCapacity:(_,r)=>({value:r.command.length<=6})});
    for(const [hard,fail] of [[true,false],[true,true],[false,true]]){
        const input=names.map(n=>member(n,{description:'partition barrier',script:[
            {...def(false).script,stopOnError:hard,result:report},
            {command:'global:summary'}
        ]}));
        const p=f.plan(input);
        const started=new Set(),finished=new Set();
        let release;
        const gate=new Promise(resolve=>release=resolve);
        const visited=[];
        const r=await runExecutionPlan(p,async n=>{
            visited.push(n.id);
            if(n.step===1){
                started.add(n.id);
                if(started.size===3)release();
                await gate;
                finished.add(n.id);
                return {value:{kind:'exited',code:fail&&n.members.includes('a')?1:0}};
            }
            assert.equal(finished.size,3);
            return {value:{kind:'completed'}};
        },3);
        assert.equal(started.size,3);
        assert.equal(visited.length,hard&&fail?3:4);
        assert.equal(ok(r).results.length,4);
        assert.equal(ok(r).succeeded,!fail);
        assert.equal(ok(r).results.filter(r=>r.kind==='failed').length,fail?1:0);
        assert.equal(ok(r).results.filter(r=>r.kind==='blocked').length,hard&&fail?1:0);
    }
});

test('one native command has no outcome barrier; genuine upstream failures still block partitions',async()=>{
    const names=['a','b','c'],edges=[['b','a'],['c','b']];
    const f=setup(names,edges,true,{commandCapacity:()=>({value:true})});
    const native=f.plan(names.map(n=>member(n,def(true,{nativeLinksOrder:true}))));
    assert.equal(native.schedule.nodes.size,1);
    assert.equal([...native.schedule.nodes.values()][0].continueOnFail,false);
    const split=setup(names,edges,true,{commandCapacity:(_,r)=>({value:r.command.length<=6})});
    const p=split.plan(names.map(n=>member(n,{description:'partition barrier',script:[
        {command:'global:prepare'},
        def(true).script,
        {command:'global:after'}
    ]})));
    const visited=[];
    const r=await runExecutionPlan(p,async n=>{
        visited.push(n.action.command);
        return {value:{kind:'exited',code:1}};
    },4);
    assert.deepEqual(visited,['prepare']);
    assert.equal(ok(r).results.filter(r=>r.kind==='failed').length,1);
    assert.equal(ok(r).results.filter(r=>r.kind==='blocked').length,4);
    assert.equal(ok(r).results.length,5);
});

test('compatible groups at the same workspace occurrence can interleave without a failure barrier cycle',async()=>{
    const names=['a','b','c','d'],edges=[['b','a'],['c','b'],['d','c']];
    const f=setup(names,edges,true,{commandCapacity:(_,r)=>({value:r.command.length<=6})});
    const input=names.map((n,i)=>member(n,{description:'partition barrier',script:[
        def(true).script,
        {command:'file:after'}
    ]},{contributionNames:[i%2?'odd':'even']}));
    const p=f.plan(input),visited=[];
    const r=await runExecutionPlan(p,async n=>{
        visited.push(n.members[0]);
        return {value:{kind:'exited',code:n.members[0]==='a'?1:0}};
    },4);
    assert.deepEqual(visited,names);
    assert.equal(ok(r).results.filter(r=>r.kind==='failed').length,1);
    assert.equal(ok(r).results.filter(r=>r.kind==='blocked').length,4);
});

test('a compatible group containing just one command still participates in a split occurrence barrier',async()=>{
    const names=['a','b','c'],edges=[['b','a'],['c','b']];
    const f=setup(names,edges,true,{commandCapacity:(_,r)=>({value:r.command.length<=6})});
    const p=f.plan(names.map(n=>member(n,{description:'mixed groups',script:[
        def(true).script,
        {command:'global:after'}
    ]},{contributionNames:n==='a'?['single']:['common']})));
    const visited=[];
    const r=await runExecutionPlan(p,async n=>{
        visited.push(n.members[0]);
        return {value:{kind:'exited',code:n.members[0]==='a'?1:0}};
    },3);
    assert.deepEqual(visited,names);
    assert.equal(ok(r).results.filter(r=>r.kind==='failed').length,1);
    assert.equal(ok(r).results.filter(r=>r.kind==='blocked').length,2);
});

test('profile-only partition failure also waits for every producer and keeps metrics on ordinary nodes',async()=>{
    const names=['a','b','c'],f=setup(names,[],false,{
        profileDurations:new Map([['a',100],['b',9000],['c',100]].map(([n,v])=>[profileDurationKey(n,'check',1),v]))
    });
    const p=f.plan(names.map(n=>member(n,{description:'profile-only',script:[
        {...def(false).script,commandPartition:false,profilePartition:{slowFactor:4,minimumMs:5000},result:report},
        {command:'global:after'}
    ]})));
    const visited=[];
    const r=await runExecutionPlan(p,async n=>{
        assert.equal(n.step,1);
        visited.push(...n.action.reports.map(report=>report.module));
        return {value:{kind:'exited',code:n.members.includes('b')?1:0}};
    },1);
    assert.deepEqual(visited.sort(),names);
    assert.equal(ok(r).results.filter(r=>r.kind==='success').length,1);
    assert.equal(ok(r).results.filter(r=>r.kind==='failed').length,1);
    assert.equal(ok(r).results.filter(r=>r.kind==='blocked').length,1);
});
