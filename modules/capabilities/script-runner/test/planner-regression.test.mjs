import {isDeepStrictEqual as sameScriptData} from 'node:util';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
// Adapted from Haskell CompositionSpec and ExecutionGraphSpec; use the public
// TypeScript planner and compare graph relations, not implementation order.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import nativePaths,{resolve} from 'node:path';
const paths={...nativePaths,windowsIsAbsolute:nativePaths.win32.isAbsolute};
const {parseScriptFragments,standardExecutorSyntax}=require('@laoban/script-config');

const {valueOrThrow:ok,value}=require('@laoban/errors');

const {dependencyClosure,graphEdges}=require('@laoban/graph');

const {expandScriptComposition,normaliseExecutionPlan,restrictExpansion,wireModuleLinks,wireSingletonBarriers,edge,runExecutionPlan}=require('../src/index');

const names=['alpha','beta','gamma'],root=resolve('fixture');
const def=(script,options={})=>({description:'test',script,...options});
const step=(name,command,dependsOn=[],options={})=>({name,command,dependsOn,...options});
const member=(name,scripts,variables={},extra={})=>({name,projectDirectory:root,directory:resolve(root,name),
    variables:{name,...variables},programVariables:{projectValue:'project'},contributionNames:['common'],
    scripts:ok(parseScriptFragments('fixture',scripts)),syntax:standardExecutorSyntax,...extra});
const expand=(members)=>expandScriptComposition('check',members,{paths,sameScriptData,platform:'linux'});
const plan=(members,reduce=false)=>ok(normaliseExecutionPlan(paths,ok(expand(members)),reduce));
const nodes=p=>[...p.graph.nodes.values()];
const find=(p,module,step,path=[])=>{
    const matches=nodes(p).filter(n=>n.target.module===module&&n.step===step&&JSON.stringify(n.path.map(s=>s.step))===JSON.stringify(path));
    assert.equal(matches.length,1);return matches[0];
};
const deps=(p,n)=>p.graph.outgoing.get(n.id);
const ids=xs=>[...new Set(xs.map(x=>typeof x==='string'?x:x.id))].sort();
const expectDeps=(p,n,required)=>assert.deepEqual(ids([...deps(p,n).keys()]),ids(required));
const skipped=n=>({...n,action:{kind:'skipped',reason:'rejected',reference:false}});
const graph=(edges)=>({outgoing:new Map(names.map(n=>[n,new Map(edges.filter(([a])=>a===n).map(([,b,k])=>[b,new Set(k)]))])),
    incoming:new Map(names.map(n=>[n,new Map(edges.filter(([,b])=>b===n).map(([a,,k])=>[a,new Set(k)]))]))});
const basic=(n)=>ok(expand([member('alpha',{check:def(Array.from({length:n},(_,i)=>step('s'+i,'echo '+i)))})])).candidates;
const signature=p=>({nodes:ids(nodes(p)),edges:graphEdges(p.graph).map(([a,b,r])=>[a,b,[...r].sort()]),skips:ids(p.skipped),singleton:[...p.singletons].sort()});

test('Haskell repeated nested calls keep distinct identities and per-module chains; input order invariant',()=>{
    const defs={check:def([step('pre','file:pre'),step('first','script:child',['pre']),step('second','script:child',['first']),step('post','file:post',['second'])]),
        child:def([step('one','script:leaf'),step('two','script:leaf',['one'])]),leaf:def('file:${name}')};
    const members=names.map(n=>member(n,defs)),p=plan(members);
    assert.equal(nodes(p).length,18);assert.deepEqual(p.generations.map(g=>g.length),[3,3,3,3,3,3]);
    for(const n of names){
        const chain=[find(p,n,1),find(p,n,1,[2,1]),find(p,n,1,[2,2]),find(p,n,1,[3,1]),find(p,n,1,[3,2]),find(p,n,4)];
        for(let i=1;i<chain.length;i++)expectDeps(p,chain[i],[chain[i-1]]);
        for(const leaf of chain.slice(1,-1))assert.equal(leaf.action.command,n);
    }
    assert.deepEqual(signature(p),signature(plan([...members].reverse())));
});
test('Haskell mixed child definitions fan in/out by compatible membership, not global generations',()=>{
    const defs=language=>({check:def([step('pre','file:pre'),step('call','script:compile',['pre']),step('post','file:post',['call']),
        step('join','global:join',['call']),step('independent','global:independent')]),
        compile:def([step('setup','global:'+language+' ${projectValue}'),step('finish','file:finish',['setup'])])});
    const p=plan(names.map(n=>member(n,defs(n==='beta'?'haskell':'typescript'))));
    assert.equal(nodes(p).length,13);
    const ts=nodes(p).find(n=>n.action.command==='typescript project'),hs=nodes(p).find(n=>n.action.command==='haskell project');
    expectDeps(p,ts,[find(p,'alpha',1),find(p,'gamma',1)]);expectDeps(p,hs,[find(p,'beta',1)]);
    for(const n of names){
        const child=find(p,n,2,[2]);expectDeps(p,child,[n==='beta'?hs:ts]);expectDeps(p,find(p,n,3),[child]);
    }
    expectDeps(p,find(p,null,4),names.map(n=>find(p,n,2,[2])));expectDeps(p,find(p,null,5),[]);
});
test('Haskell all 512 overlapping child partitions and reference guard masks',()=>{
    const defs={check:def([step('first','script:${first}'),step('second','script:${second}',['first'],{guard:{value:'${enabled}'}}),step('finish','file:finish',['second'])]),
        a:def('global:a'),b:def('global:b'),c:def('global:c'),d:def('global:d')};
    for(let a=0;a<8;a++)for(let b=0;b<8;b++)for(let mask=0;mask<8;mask++){
        const first=i=>a&(1<<i)?'a':'b',second=i=>b&(1<<i)?'c':'d',active=i=>!!(mask&(1<<i));
        const p=plan(names.map((n,i)=>member(n,defs,{first:first(i),second:second(i),enabled:active(i)})));
        const command=name=>nodes(p).find(n=>n.action.command===name);
        for(let i=0;i<3;i++){
            const finish=find(p,names[i],3),before=command(first(i));
            if(active(i)){
                const next=command(second(i));
                expectDeps(p,next,names.flatMap((_,j)=>active(j)&&second(j)===second(i)?[command(first(j))]:[]));
                expectDeps(p,finish,[next]);
                assert.deepEqual(next.members,names.filter((_,j)=>active(j)&&second(j)===second(i)));
            }else{
                const omitted=p.skipped.find(n=>n.target.module===names[i]&&n.step===2);
                assert.ok(omitted.action.reference);expectDeps(p,finish,[before]);
                assert.deepEqual([...deps(p,finish).get(before.id)].sort(),['script','via-skipped:'+omitted.id].sort());
            }
        }
        assert.equal(p.skipped.length,names.filter((_,i)=>!active(i)).length);
    }
});
test('Haskell program compatibility: separate project, contribution and program dictionary; stale derived selection ignored',()=>{
    const defs={check:def('global:echo ${selectedModuleNames}')};
    const a=member('alpha',defs),b=member('beta',defs,{}, {programVariables:{projectValue:'project',selectedModuleNames:['stale']}});
    const p=plan([a,b]);assert.equal(nodes(p).length,1);assert.equal(nodes(p)[0].action.command,'echo ["alpha","beta"]');
    for(const other of [{projectDirectory:resolve(root,'child')},{contributionNames:['other']},{programVariables:{projectValue:'other'}}]){
        assert.equal(nodes(plan([a,member('beta',defs,{},other)])).length,2);
    }
});
test('Haskell wholly skipped child program preserves all caller prerequisites and exact skip reasons',()=>{
    const defs={check:def([step('pre','file:pre'),step('call','script:child',['pre']),step('post','file:post',['call'])]),
        child:def([step('global','global:${missing}',[],{guard:false}),step('module','file:${missing}',['global'],{guard:false})])};
    const p=plan(names.map(n=>member(n,defs)));
    assert.equal(p.skipped.length,4);assert.equal(nodes(p).length,6);
    const global=p.skipped.find(n=>n.target.module===null);
    for(const name of names){
        const post=find(p,name,3),own=p.skipped.find(n=>n.target.module===name);
        expectDeps(p,post,names.map(n=>find(p,n,1)));
        for(const reasons of deps(p,post).values())assert.deepEqual([...reasons].sort(),['script','via-skipped:'+global.id,'via-skipped:'+own.id].sort());
    }
});
test('Haskell empty, partial, totally absent, duplicate and unreachable definitions',()=>{
    const defs={check:def('file:pwd'),unused:{description:'not yet complete'}};
    const a=member('alpha',defs),b=member('beta',{});
    assert.ok(expand([]).errors);assert.ok(expand([a,a]).errors);
    const absent=expand([b]);assert.deepEqual(absent.errors,['Script check is not defined in selected modules']);assert.equal(absent.warnings,undefined);
    const many=Array.from({length:100},(_,i)=>member('missing'+i,{}));
    assert.deepEqual(expand(many),absent);
    assert.deepEqual(expand([...many].reverse()),absent);
    const absentRetry=expandScriptComposition('check',[b],{paths,sameScriptData,platform:'linux',intent:{mode:'failing',clean:false}});
    assert.deepEqual(ok(absentRetry),{candidates:[],edges:[]});assert.equal(absentRetry.warnings,undefined);
    const partial=expand([a,b]);assert.deepEqual(partial.warnings,['Script check is not defined for module beta']);assert.equal(partial.value.candidates.length,1);
    const all=expand([member('alpha',{check:def({command:'script:missing',guard:false})})]);
    assert.equal(all.warnings,undefined);const p=ok(normaliseExecutionPlan(paths,ok(all)));
    assert.equal(nodes(p).length,0);assert.equal(p.skipped.length,1);
});
test('Haskell linked guarded compile retains actual prerequisites but not unrelated tests; unrelated cycles removed before validation',()=>{
    const defs={check:def([step('prepare','file:prepare'),step('compile','file:compile',['prepare'],{guard:{value:'${enabled}'},linksOrder:true}),step('test','file:test',['compile'])])};
    const expanded=ok(expand(names.map(n=>member(n,defs,{enabled:n!=='beta'}))));
    const wired=wireModuleLinks(graph([['gamma','beta',['devLinks']],['beta','alpha',['links','peerLinks']]]),expanded);
    const p=ok(normaliseExecutionPlan(paths,ok(restrictExpansion(wired,new Set(['gamma']))),false));
    assert.equal(p.skipped.length,1);assert.equal(nodes(p).length,6); // three preparations, two compiles, gamma test
    const skippedBeta=p.skipped[0],compile=find(p,'gamma',2);
    assert.deepEqual([...deps(p,compile).get(find(p,'alpha',2).id)].sort(),['links:devLinks','links:links','links:peerLinks','via-skipped:'+skippedBeta.id].sort());
    assert.deepEqual([...deps(p,compile).get(find(p,'beta',1).id)].sort(),['script','links:devLinks','via-skipped:'+skippedBeta.id].sort());
    const cyclic=wireModuleLinks(graph([['alpha','beta',['links']],['beta','alpha',['links']]]),expanded);
    assert.ok(normaliseExecutionPlan(paths,cyclic).errors);
    assert.equal(nodes(ok(normaliseExecutionPlan(paths,ok(restrictExpansion(cyclic,new Set(['gamma'])))))).length,3);
});
test('Haskell guarded reference carries caller preparation and crosses transparent link without cross-linking later calls',()=>{
    const defs={check:def([step('before','file:before'),step('call','script:child',['before'],{guard:'${enabled}'}),step('after','file:after',['call']),step('again','script:child',['after'])]),
        child:def([step('prepare','file:prepare'),step('compile','file:compile',['prepare'],{linksOrder:true})])};
    const expanded=ok(expand(names.map(n=>member(n,defs,{enabled:n!=='beta'}))));
    const wired=wireModuleLinks(graph([['gamma','beta',['links']],['beta','alpha',['devLinks']]]),expanded);
    const p=ok(normaliseExecutionPlan(paths,wired,false)),g=find(p,'gamma',2,[2]),a=find(p,'alpha',2,[2]),later=find(p,'alpha',2,[4]),before=find(p,'beta',1);
    const omitted=p.skipped.find(n=>n.target.module==='beta');
    assert.deepEqual([...deps(p,g).get(a.id)].sort(),['links:links','links:devLinks'].sort());
    assert.equal(deps(p,g).has(later.id),false);
    assert.deepEqual([...deps(p,g).get(before.id)].sort(),['script','links:links','via-skipped:'+omitted.id].sort());
});
test('Haskell candidate validation rejects duplicate, missing endpoints, mixed scopes, empty labels, even entirely skipped cycles',()=>{
    const [a,b]=basic(2);
    const mixed={...skipped(a),id:'other-scope',target:{scope:'workspace',module:null}};
    for(const [candidates,edges] of [
        [[a,a],[]],[[a],[edge(a.id,b.id,'script')]],[[a,mixed],[]],
        [[a,b],[edge(b.id,a.id)]],[[skipped(a),skipped(b)],[edge(a.id,b.id,'script'),edge(b.id,a.id,'script')]]
    ])assert.ok(normaliseExecutionPlan(paths,{candidates,edges}).errors,JSON.stringify(candidates));
});
test('Haskell diamond contraction unions all direct and bypass reasons and stops at first runnable dependency',()=>{
    const [a,b,c,d,e,f,g]=basic(7),candidates=[a,skipped(b),skipped(c),skipped(d),e,f,g];
    const edges=[edge(b.id,a.id,'script'),edge(c.id,a.id,'links:links'),edge(d.id,b.id,'links:devLinks'),edge(d.id,c.id,'script'),edge(e.id,d.id,'script'),edge(e.id,a.id,'direct'),edge(f.id,e.id,'script')];
    const p=ok(normaliseExecutionPlan(paths,{candidates,edges},false));
    assert.deepEqual([...deps(p,e).get(a.id)].sort(),['script','links:links','links:devLinks','direct',...p.skipped.map(n=>'via-skipped:'+n.id)].sort());
    expectDeps(p,f,[e]);expectDeps(p,g,[]);assert.deepEqual(p.generations.map(x=>x.length),[2,1,1]);
    assert.deepEqual(signature(p),signature(ok(normaliseExecutionPlan(paths,{candidates:[...candidates].reverse(),edges:[...edges].reverse()},false))));
});
test('Haskell all 512 flat DAG/barrier/guard combinations: reachability, exclusivity, reduction and repeat wiring',()=>{
    const base=basic(3),pairs=[[1,0],[2,0],[2,1]];
    for(let mask=0;mask<8;mask++)for(let barriers=0;barriers<8;barriers++)for(let live=0;live<8;live++){
        const candidates=base.map((n,i)=>({...((live&(1<<i))?n:skipped(n)),singleton:!!(barriers&(1<<i))}));
        const edges=pairs.flatMap(([a,b],i)=>mask&(1<<i)?[edge(base[a].id,base[b].id,'script')]:[]);
        const expectedPairs=pairs.filter(([a,b],i)=>mask&(1<<i)||barriers&(1<<a)||barriers&(1<<b));
        const closure=i=>{const found=new Set([i]);for(let j=0;j<3;j++)for(const [a,b] of expectedPairs)if(found.has(a))found.add(b);return found;};
        const active=[0,1,2].filter(i=>live&(1<<i)),exclusive=active.filter(i=>active.every(j=>closure(i).has(j)||closure(j).has(i)));
        const exp={candidates,edges},raw=ok(normaliseExecutionPlan(paths,exp,false)),reduced=ok(normaliseExecutionPlan(paths,exp));
        for(const p of [raw,reduced]){
            assert.deepEqual(ids(nodes(p)),ids(active.map(i=>base[i])));
            assert.deepEqual([...p.singletons].sort(),ids(exclusive.map(i=>base[i])));
            assert.deepEqual(ids(p.skipped),ids(base.filter((_,i)=>!(live&(1<<i)))));
            for(const i of active)assert.deepEqual([...dependencyClosure(p.graph,[base[i].id])].sort(),ids(active.filter(j=>closure(i).has(j)).map(j=>base[j])));
        }
        assert.deepEqual(signature(reduced),signature(ok(normaliseExecutionPlan(paths,{candidates:[...candidates].reverse(),edges}))));
        const wired=wireSingletonBarriers(exp);assert.deepEqual(wireSingletonBarriers(wired),wired);
        assert.deepEqual(signature(reduced),signature(ok(normaliseExecutionPlan(paths,wired))));
    }
});
test('Haskell skipped singleton fences still propagate hard failure; soft failure releases downstream',async()=>{
    for(const enabled of [true,false])for(const hard of [true,false]){
        const defs={check:def([step('pre','file:pre',[],{stopOnError:hard}),step('barrier','global:fence',[],{singleton:true,guard:enabled}),step('post','file:post')])};
        const p=plan(names.map(n=>member(n,defs)));
        assert.deepEqual(p.generations.map(g=>g.length),enabled?[3,1,3]:[3,3]);
        const barrier=enabled?find(p,null,2):p.skipped[0];
        for(const n of names){
            const post=find(p,n,3);
            expectDeps(p,post,enabled?[barrier]:names.map(m=>find(p,m,1)));
            if(!enabled)for(const reasons of deps(p,post).values())assert.ok(reasons.has('via-skipped:'+barrier.id));
        }
        const visited=[];
        const result=ok(await runExecutionPlan(p,async n=>{visited.push(n.id);return value({kind:'exited',code:n.step===1&&n.target.module==='alpha'?1:0});}));
        assert.equal(result.succeeded,false);assert.equal(result.results.filter(r=>r.kind==='blocked').length,hard?3+Number(enabled):0);
        assert.equal(new Set(visited).size,visited.length);
    }
});
test('Haskell reduction preserves the blocked/successful node sets after guard contraction creates a redundant edge',async()=>{
    for(const hard of [true,false]){
        const [first,second,third,fourth,fifth]=basic(5);
        const fail={...first,action:{...first.action,stopOnError:hard}};
        const candidates=[fail,second,skipped(third),fourth,fifth];
        const edges=[edge(second.id,first.id,'script'),edge(third.id,first.id,'script'),edge(fourth.id,second.id,'script'),edge(fourth.id,third.id,'script')];
        const raw=ok(normaliseExecutionPlan(paths,{candidates,edges},false)),reduced=ok(normaliseExecutionPlan(paths,{candidates,edges}));
        assert.equal(deps(raw,fourth).size,2);expectDeps(reduced,fourth,[second]);
        assert.deepEqual(raw.generations,reduced.generations);
        const visit=async n=>value({kind:'exited',code:n.id===first.id?1:0});
        const results=await Promise.all([raw,reduced].map(p=>runExecutionPlan(p,visit)));
        const status=result=>result.value.results.map(r=>[r.id,r.kind]).sort();
        assert.deepEqual(status(results[0]),status(results[1]));
        assert.equal(results[0].value.results.filter(r=>r.kind==='blocked').length,hard?2:0);
    }
});
test('Haskell caller DAG boundaries: only entries get caller prerequisites, caller waits for exits, policy belongs to concrete child',()=>{
    const defs={check:def([step('before','file:before'),step('call','script:child',['before']),step('after','file:after',['call']),step('independent','file:independent')]),
        child:def([step('later','file:later',['fast']),step('slow','file:slow'),step('fast','file:fast',[],{stopOnError:false,status:true,directory:'sub'})])};
    const p=plan(names.map(n=>member(n,defs)));
    for(const n of names){
        const before=find(p,n,1),later=find(p,n,1,[2]),slow=find(p,n,2,[2]),fast=find(p,n,3,[2]);
        expectDeps(p,slow,[before]);expectDeps(p,fast,[before]);expectDeps(p,later,[fast]);expectDeps(p,find(p,n,3),[later,slow]);
        expectDeps(p,find(p,n,4),[]);assert.equal(fast.action.stopOnError,false);assert.equal(fast.action.status,true);
        assert.equal(fast.action.directory,resolve(root,n,'sub').replaceAll('\\','/'));
    }
});
test('Haskell mixed per-module guard contracts only its own predecessor and allows earlier eligibility',()=>{
    const defs={check:def([step('first','file:pwd'),step('guarded','file:pwd',['first'],{guard:'${enabled}'}),step('last','file:pwd',['guarded'])])};
    const p=plan(names.map(n=>member(n,defs,{enabled:n!=='beta'})));
    assert.equal(p.skipped.length,1);assert.equal(p.skipped[0].target.module,'beta');
    for(const n of names){
        const last=find(p,n,3),prior=find(p,n,n==='beta'?1:2);
        expectDeps(p,last,[prior]);
        assert.deepEqual([...deps(p,last).get(prior.id)].sort(),n==='beta'?['script','via-skipped:'+p.skipped[0].id].sort():['script']);
    }
    assert.deepEqual(p.generations.map(g=>g.length),[3,3,2]);
});
test('Haskell typed guard matrix, missing command/directory bypass, unsupported make only rejected when active',()=>{
    for(const [guard,expected,reason] of [
        [{value:'${absent}'},false,'missing'],[{value:'${absent}',default:true},true],
        [{value:false,default:true},false,'rejected'],[{value:null,default:true},false,'rejected'],
        [{value:0},false,'rejected'],[{value:1},true],[{value:'${absent}',default:0},false,'default-rejected'],
        [{value:'${absent}',default:'no',equals:'yes'},false,'default-equality-rejected'],
        [{value:'${projectValue}',equals:'other'},false,'equality-rejected']
    ]){
        const result=expand(names.map(n=>member(n,{check:def({command:'global:echo yes',guard})})));
        assert.deepEqual(result.warnings??[],[]);const p=ok(normaliseExecutionPlan(paths,ok(result)));
        assert.equal(nodes(p).length,Number(expected));if(!expected)assert.equal(p.skipped[0].action.reason,reason);
    }
    const p=plan(names.map(n=>member(n,{check:def({command:'file:${missing}',directory:'${missing}',guard:false,make:true})})));
    assert.equal(nodes(p).length,0);assert.equal(p.skipped.length,3);
    assert.ok(expand([member('alpha',{check:def({command:'file:pwd',make:true})})]).errors);
});
test('Haskell consecutive omitted singleton fences, OS skips, and mixed requested cardinality',()=>{
    const defs={check:def([step('before','file:pwd'),step('fence','global:${missing}',[],{singleton:true,guard:false}),
        step('os','global:${missing}',[],{singleton:true,osGuard:'windows'}),step('after','file:pwd')])};
    const p=plan(names.map(n=>member(n,defs)));
    assert.deepEqual(p.generations.map(g=>g.length),[3,3]);assert.equal(p.singletons.size,0);
    assert.deepEqual(p.skipped.map(n=>n.action.reason).sort(),['os-mismatch','rejected']);
    for(const n of names){
        const last=find(p,n,4);expectDeps(p,last,names.map(m=>find(p,m,1)));
        for(const labels of deps(p,last).values())for(const skippedNode of p.skipped)assert.ok(labels.has('via-skipped:'+skippedNode.id));
    }
    const raw=ok(expand(names.map(n=>member(n,{check:def('file:pwd')}))));
    const altered={...raw,candidates:raw.candidates.map((n,i)=>({...n,singleton:i===0}))};
    assert.match(normaliseExecutionPlan(paths,altered).errors.join(' '),/singleton/);
    const one=plan(names.map(n=>member(n,{check:def({command:'file:pwd',singleton:true,guard:{value:'${name}',equals:'alpha'}})})));
    assert.equal(nodes(one).length,1);assert.equal(one.singletons.size,1);assert.equal(one.skipped.length,2);
});

test('parallel interpreter honours singleton barriers, including guarded fences', {timeout:5000},async()=>{
    const gate=()=>{let resolve;const promise=new Promise(r=>resolve=r);return {promise,resolve};};
    for(const enabled of [true,false]){
        const defs={check:def([step('pre','file:pre'),step('fence','global:fence',[],{singleton:true,guard:enabled}),step('post','file:post')])};
        const p=plan(names.map(n=>member(n,defs))),start=gate(),released=gate();
        let before=0,running=0,completed=0,seenFence=false;
        const result=runExecutionPlan(p,async n=>{
            if(n.step===1){running++;if(++before===3)start.resolve();await released.promise;running--;completed++;}
            if(n.step===2){assert.equal(completed,3);assert.equal(running,0);seenFence=true;}
            if(n.step===3){assert.equal(completed,3);assert.equal(seenFence,enabled);}
            return value({kind:'completed'});
        },3);
        try{await start.promise;}finally{released.resolve();}
        assert.equal(ok(await result).succeeded,true);
    }
});

test('profile partition: independent groups, per-group variables and reports, fan-in and exact make selection',async()=>{
    const {profileDurationKey}=require('../src/index');
    const names=['a','b','c','d','e','f','unknown'];
    const policy={slowFactor:4,minimumMs:5000};
    const definitions={check:def(['script:test','global:summary']),test:def([
        {command:'file:prepare',make:true},
        {command:'global:pnpm ${validationModuleNames|join(" ")}',profilePartition:policy,stopOnError:false,
            result:[{scope:'workspace',source:'execution'},{scope:'modules',file:'test.json',clean:{file:'test.json'},extractor:'jq',extract:'{}'}]}
    ])};
    const members=names.map(n=>member(n,definitions));
    const profileDurations=new Map(names.slice(0,6).map((n,i)=>[profileDurationKey(n,'test',2),[700,800,900,1000,6000,50000][i]]));
    const expand=(members,impactedModules=new Set(names),durations=profileDurations)=>ok(expandScriptComposition('check',members,{paths,sameScriptData,platform:'linux',impactedModules,profileDurations:durations}));
    const p=ok(normaliseExecutionPlan(paths,expand(members),false));
    const producers=nodes(p).filter(n=>n.profilePartition);
    assert.equal(producers.length,3);
    assert.deepEqual(producers.map(n=>n.members),[['f'],['e'],['a','b','c','d','unknown']]);
    for(const producer of producers){
        assert.equal(producer.action.command,'pnpm '+producer.members.join(' '));
        assert.deepEqual(producer.action.reports.map(r=>r.module),producer.members);
        expectDeps(p,producer,nodes(p).filter(n=>n.step===1&&n.target.module&&producer.members.includes(n.target.module)));
    }
    const summary=nodes(p).find(n=>n.action.command==='summary');
    expectDeps(p,summary,producers);
    assert.deepEqual(signature(p),signature(ok(normaliseExecutionPlan(paths,expand([...members].reverse()),false))));
    const selected=expand(members,new Set(['a','b','c','f'])).candidates.filter(n=>n.profilePartition);
    assert.deepEqual(selected.map(n=>n.members),[['f'],['a','b','c']]);
    const twoSelected=expand(members,new Set(['a','f'])).candidates.filter(n=>n.profilePartition);
    assert.deepEqual(twoSelected.map(n=>n.members),[['f'],['a']]);
    const noHistory=expand(members,new Set(names),new Map()).candidates.filter(n=>n.profilePartition);
    assert.equal(noHistory.length,1);
    assert.deepEqual(noHistory[0].members,names);
    // A deterministic gate proves all producers are active concurrently, and
    // a soft failure does not block the other groups or the final summary.
    let release;
    const gate=new Promise(resolve=>release=resolve);
    const started=new Set();
    const run=await runExecutionPlan(p,async n=>{
        if(n.profilePartition){
            started.add(n.id);if(started.size===3)release();
            await gate;
            return value({kind:'exited',code:n.members.includes('e')?1:0});
        }
        if(n===summary)assert.equal(started.size,3);
        return value({kind:'exited',code:0});
    },8);
    assert.equal(ok(run).succeeded,false);
    assert.equal(ok(run).results.filter(r=>r.kind==='failed').length,1);
    assert.equal(ok(run).results.filter(r=>r.kind==='blocked').length,0);
});

test('profile partition algebra: disjoint exhaustive groups, stable ties and insufficient evidence',()=>{
    const {partitionByProfile}=require('../src/index');
    const policy={slowFactor:4,minimumMs:5000};
    const members=['a','b','c','d','e','f'];
    for(let mask=0;mask<64;mask++){
        const timings=[500,800,1000,8000,10000,NaN];
        const get=n=>mask&(1<<members.indexOf(n))?timings[members.indexOf(n)]:undefined;
        const groups=partitionByProfile(members,get,policy);
        assert.deepEqual(groups.flat().sort(),members);
        assert.equal(new Set(groups.flat()).size,members.length);
        assert.ok(groups.filter(g=>g.length>1).length<=1);
        assert.deepEqual(partitionByProfile(members,get,policy),groups);
    }
    assert.deepEqual(partitionByProfile(members,()=>undefined,policy),[members]);
    assert.deepEqual(partitionByProfile(members,n=>n==='a'?50000:undefined,policy),[members]);
    assert.deepEqual(partitionByProfile(members,n=>n==='a'?3000:1,policy),[members]);
});

test('profile partition is only allowed on nonexclusive workspace steps with independent module reports',()=>{
    const policy={slowFactor:4,minimumMs:5000};
    for(const command of ['file:hello','script:child']){
        const result=expand([member('alpha',{check:def({command,profilePartition:policy}),child:def('global:child')})]);
        assert.match(result.errors.join(' '),/profilePartition/);
    }
    assert.match(expand([member('alpha',{check:def({command:'global:hello',singleton:true,profilePartition:policy})})]).errors.join(' '),/profilePartition/);
    for(const invalid of [{slowFactor:1,minimumMs:5000},{slowFactor:4,minimumMs:-1},true,{slowFactor:4,minimumMs:5,extra:true}]){
        assert.match(parseScriptFragments('fixture',{check:def({command:'global:hello',profilePartition:invalid})}).errors.join(' '),/profilePartition/);
    }
});

test('sparse profile history: isolate a known slow module even with only two known estimates',()=>{
    const {partitionByProfile}=require('../src/index');
    const policy={slowFactor:4,minimumMs:5000};
    const members=['script-runner','cli',...Array.from({length:27},(_,i)=>'unknown-'+i)];
    const times=new Map([['script-runner',1830],['cli',65970]]);
    const groups=partitionByProfile(members,n=>times.get(n),policy);
    assert.deepEqual(groups,[['cli'],members.filter(n=>n!=='cli')]);
    assert.deepEqual(partitionByProfile(members,n=>n==='cli'?65970:undefined,policy),[members]);
    assert.deepEqual(partitionByProfile(members,n=>n==='cli'?7320:n==='script-runner'?1830:undefined,policy),[members]);
    // Two fast and two slow measurements still reference the faster half.
    const four=['a','b','c','d'],duration=n=>[1000,2000,20000,40000][four.indexOf(n)];
    assert.deepEqual(partitionByProfile(four,duration,policy),[['d'],['c'],['a','b']]);
});

test('reverse links order is per occurrence, crosses guarded and transparent modules, and leaves script edges forward',()=>{
    const defs={check:def([step('prepare','file:prepare'),step('remove','file:remove',['prepare'],{guard:{value:'${enabled}'},linksOrder:'reverse'}),step('finish','file:finish',['remove'])])};
    const links=graph([['gamma','beta',['devLinks']],['beta','alpha',['links','peerLinks']]]);
    const expansion=ok(expand(names.map(n=>member(n,defs,{enabled:n!=='beta'}))));
    const p=ok(normaliseExecutionPlan(paths,ok(restrictExpansion(wireModuleLinks(links,expansion),new Set(['alpha']))),false));
    const a=find(p,'alpha',2),g=find(p,'gamma',2),omitted=p.skipped[0];
    assert.equal(omitted.target.module,'beta');
    assert.deepEqual([...deps(p,a).get(g.id)].sort(),['links:devLinks','links:links','links:peerLinks','via-skipped:'+omitted.id].sort());
    assert.ok(deps(p,a).has(find(p,'alpha',1).id));
    assert.ok(deps(p,find(p,'alpha',3)).has(a.id));
    assert.equal(nodes(p).some(n=>n.step===3&&n.target.module!=='alpha'),false);
    const transparent=ok(expand(['alpha','gamma'].map(n=>member(n,defs,{enabled:true}))));
    const direct=ok(normaliseExecutionPlan(paths,wireModuleLinks(links,transparent),false));
    assert.deepEqual([...deps(direct,find(direct,'alpha',2)).get(find(direct,'gamma',2).id)].sort(),['links:devLinks','links:links','links:peerLinks']);
    const cyclic=graph([['alpha','beta',['links']],['beta','alpha',['links']]]);
    assert.ok(normaliseExecutionPlan(paths,wireModuleLinks(cyclic,expansion)).errors);
});
test('CLI override changes module leaves, including nested scripts, without ordering workspace commands or reversing script steps',()=>{
    const defs={check:def(['global:prepare','script:child']),child:def([{command:'file:one',linksOrder:true},{command:'file:two',linksOrder:false}])};
    const members=names.map(n=>member(n,defs));
    const links=graph([['gamma','beta',['links']],['beta','alpha',['links']]]);
    for(const order of ['reverse',true,false]){
        const expanded=ok(expandScriptComposition('check',members,{paths,sameScriptData,platform:'linux',intent:{mode:'build',clean:false,linksOrder:order}}));
        const p=ok(normaliseExecutionPlan(paths,wireModuleLinks(links,expanded),false));
        assert.equal(find(p,null,1).linksOrder,false);
        for(const n of names){
            const first=find(p,n,1,[2]),second=find(p,n,2,[2]);
            assert.equal(first.linksOrder,order); assert.equal(second.linksOrder,order);
            assert.ok(deps(p,second).has(first.id));
            assert.ok(deps(p,first).has(find(p,null,1).id));
        }
        assert.equal(deps(p,find(p,'alpha',1,[2])).has(find(p,'beta',1,[2]).id),order==='reverse');
        assert.equal(deps(p,find(p,'beta',1,[2])).has(find(p,'alpha',1,[2]).id),order===true);
    }
});

test('plan validation respects the injected Windows or POSIX absolute-path rules',()=>{
    const [a]=basic(1),candidate={...a,action:{...a.action,directory:'C:\\Repo'}};
    const expansion={candidates:[candidate],edges:[]};
    assert.equal(nodes(ok(normaliseExecutionPlan(nativePaths.win32,expansion))).length,1);
    assert.match(normaliseExecutionPlan(nativePaths.posix,expansion).errors.join(' '),/absolute directory/);
});

test('workspace selection filters before impact and profile partitioning, retains skipped dependency frontiers',()=>{
    const {profileDurationKey}=require('../src/index');
    const selection="${workspaceModules|filter('${item.module.test|default(true)}')|map('${item.name}')}";
    const definitions={check:def(['script:test','global:summary']),test:def([
        {command:'file:prepare',guard:'${module.test|default(true)}',make:true},
        {command:'global:pnpm ${allValidationModules ? "all" : validationModuleNames|join(" ")}',selectModules:selection,
            guard:'${hasValidationModules}',profilePartition:{slowFactor:4,minimumMs:5000},stopOnError:false,
            result:[{scope:'workspace',source:'execution'},{scope:'modules',file:'test.json',clean:{file:'test.json'},extractor:'jq',extract:'{}'}]}
    ])};
    const names=['fast','other','slow','disabled','unknown'];
    const members=names.map(n=>member(n,definitions,{module:n==='disabled'?{test:false}:{}}));
    // The excluded slow timing must not cause a partition or alter the eligible baseline.
    const durations=new Map([['fast',700],['slow',7000],['disabled',50000]].map(([n,ms])=>[profileDurationKey(n,'test',2),ms]));
    const opts={paths,sameScriptData,platform:'linux',profileDurations:durations,projectModuleNames:new Map([[root,new Set(names)]])};
    const inspect=(overrides={})=>ok(normaliseExecutionPlan(paths,ok(expandScriptComposition('check',members,{...opts,...overrides})),false));
    const producers=p=>nodes(p).filter(n=>n.profilePartition);
    for(const [overrides,expected] of [
        [{intent:{mode:'build',clean:false},impactedModules:new Set(['disabled'])},[['slow'],['fast','other','unknown']]],
        [{impactedModules:new Set(['fast','slow','disabled'])},[['slow'],['fast']]],
        [{intent:{mode:'failing',clean:false},impactedModules:new Set(['other','disabled'])},[['other']]],
        [{impactedModules:new Set(['disabled'])},[]],
        [{impactedModules:new Set()},[]],
        [{intent:{mode:'build',clean:false},profileDurations:new Map()},[['fast','other','slow','unknown']]]
    ]){
        const p=inspect(overrides),ps=producers(p);
        assert.deepEqual(ps.map(n=>n.action.validationMembers),expected);
        const summary=nodes(p).find(n=>n.action.command==='summary');
        assert.ok(summary);
        for(const n of ps){
            assert.equal(n.action.command,'pnpm '+n.action.validationMembers.join(' '));
            assert.deepEqual(n.action.reports.map(r=>r.module),n.action.validationMembers);
            assert.ok(n.action.reports.every(r=>r.definition.clean.file==='test.json'));
            assert.ok(dependenciesOf(p,summary).has(n.id));
        }
        assert.ok(!nodes(p).some(n=>n.target.module==='disabled'));
        assert.ok(p.skipped.some(n=>n.profilePartition&&n.members.includes('disabled')));
    }
    function dependenciesOf(p,n){return new Set(p.graph.outgoing.get(n.id).keys());}
});

test('workspace selection validates shape and membership and safely skips an entirely excluded group',()=>{
    const result={scope:'modules',file:'report.txt',extractor:'jq',extract:'{}'};
    const members=selectModules=>['a','b'].map(n=>member(n,{check:def({command:'global:echo ${missing}',selectModules,result})}));
    for(const selector of ['text','${true}',"${workspaceModules|map('${item}')}", "${workspaceModules|map('a')}", "${workspaceModules|map('bogus')}"]){
        assert.match(expand(members(selector)).errors.join(' '),/selectModules/);
    }
    const empty=ok(expand(members("${workspaceModules|filter('${false}')|map('${item.name}') }")));
    assert.equal(empty.candidates.length,1);assert.equal(empty.candidates[0].action.kind,'skipped');
    assert.deepEqual(empty.candidates[0].members,['a','b']);
    for(const command of ['file:pwd','script:child'])
        assert.match(expand([member('a',{check:def({command,selectModules:'${workspaceModules}'}),child:def('global:ok')})]).errors.join(' '),/selectModules/);
    for(const invalid of [false,[],{},''])
        assert.match(parseScriptFragments('fixture',{check:def({command:'global:ok',selectModules:invalid})}).errors.join(' '),/selectModules/);
});

test('workspace filtering preserves prerequisite ordering of excluded members across later module steps',()=>{
    const defs={check:def(['file:first',{command:'global:middle',selectModules:"${workspaceModules|filter('${item.module.keep|default(true)}')|map('${item.name}')}"},'file:last'])};
    const p=plan([member('alpha',defs),member('beta',defs,{module:{keep:false}})]);
    const middle=nodes(p).find(n=>n.action.command==='middle');
    assert.deepEqual(middle.members,['alpha']);
    expectDeps(p,middle,[find(p,'alpha',1)]);
    expectDeps(p,find(p,'alpha',3),[middle,find(p,'alpha',1)]);
    expectDeps(p,find(p,'beta',3),[find(p,'beta',1)]);
});

test('profile partition caps isolated slow runners even with many outliers, preserving tie order and all work',()=>{
    const {partitionByProfile}=require('../src/index');
    const fast=Array.from({length:26},(_,i)=>'fast-'+i);
    const slow=Array.from({length:24},(_,i)=>'slow-'+i);
    const members=[slow[0],...fast,...slow.slice(1),'unknown'];
    const times=new Map([...fast.map(n=>[n,1000]),...slow.map((n,i)=>[n,8000+i*1000])]);
    times.set(slow[0],100000);times.set(slow[1],100000); // Stable ties follow member order.
    const duration=n=>times.get(n),policy={slowFactor:4,minimumMs:5000};
    const longest=[slow[0],slow[1],...slow.slice(2).reverse()];
    const expected=limit=>[...longest.slice(0,limit).map(n=>[n]),members.filter(n=>!longest.slice(0,limit).includes(n))];
    assert.deepEqual(partitionByProfile(members,duration,policy),expected(2));
    for(const limit of [0,1,2,3,24,100]){
        const groups=partitionByProfile(members,duration,{...policy,maxSlowRunners:limit});
        assert.deepEqual(groups,expected(limit));
        assert.ok(groups.length<=limit+1);
        assert.deepEqual(groups.flat().sort(),[...members].sort());
    }
    assert.deepEqual(partitionByProfile(members,()=>{throw Error('disabled profile must not consult history');},{...policy,maxSlowRunners:0}),[members]);
    // Unselected timings are evidence, not work. Nonselected outliers cannot consume slots.
    const selected=[fast[0],slow[2],slow[3],slow[4],'unknown'];
    assert.deepEqual(partitionByProfile(selected,duration,policy,members),[[slow[4]],[slow[3]],[fast[0],slow[2],'unknown']]);
});
