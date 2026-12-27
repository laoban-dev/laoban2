import {test} from 'node:test';
import assert from 'node:assert/strict';
import {resolve,isAbsolute} from 'node:path';
import {errors,value,valueOrThrow} from '@laoban/errors';
import {normaliseExecutionPlan,edge} from '@laoban/script-runner';
import type {CandidateEdge,CommandVisitor,ReadyCandidate} from '@laoban/script-runner';
import {runWithValidationProgress} from '../src/validation-progress';

const candidate=(id:string,script:string,step:number,group:number,call=1):ReadyCandidate=>({
    id,rootScript:'check',path:[{step:call,script}],step,group,
    target:{scope:'workspace',module:null},members:[id],singleton:false,linksOrder:false,
    action:{kind:'ready',executor:'shell',command:id,directory:resolve('.'),status:false,stopOnError:true}
});
const plan=(candidates:ReadyCandidate[],edges:CandidateEdge[]=[])=>valueOrThrow(normaliseExecutionPlan({isAbsolute},{candidates,edges}));
const deferred=()=>{
    let release!:()=>void;
    const promise=new Promise<void>(resolve=>{release=resolve;});
    return {promise,release};
};
const harness=(ids:string[],fail:string[]=[])=>{
    let ns=0;
    const chunks:string[]=[];
    const gates=new Map(ids.map(id=>[id,{started:deferred(),complete:deferred()}]));
    const visit:CommandVisitor=async c=>{
        const gate=gates.get(c.id)!;
        gate.started.release();
        await gate.complete.promise;
        return fail.includes(c.id)?errors('failed '+c.id):value({kind:'completed'});
    };
    return {get lines(){return chunks.join('').trim().split('\n').map(line=>line.trim());},
        get text(){return chunks.join('');},
        visit,clock:{monotonicNanoseconds:()=>ns},output:(s:string)=>chunks.push(s),
        start:(id:string)=>gates.get(id)!.started.promise,
        finish:async(id:string,seconds:number)=>{
            ns=seconds*1e9;gates.get(id)!.complete.release();
            await new Promise<void>(resolve=>setImmediate(resolve));
        }};
};

test('parallel producers share a wall-clock span and complete before their dependent step starts',async()=>{
    const p=plan([{...candidate('a','test',1,1),workspacePartition:true},{...candidate('b','test',1,2),workspacePartition:true},candidate('c','test',2,3)],
        [edge('c','a','script'),edge('c','b','script')]);
    const h=harness(['a','b','c']);
    const running=runWithValidationProgress(p,h.visit,2,h.clock,h.output);
    await Promise.all([h.start('a'),h.start('b')]);
    assert.deepEqual(h.lines,['0.00s test (step 1)…']);
    assert.ok(h.text.endsWith('test (step 1)…'));
    await h.finish('a',2);
    assert.deepEqual(h.lines,['0.00s test (step 1)…']);
    await h.finish('b',5);
    await h.start('c');
    assert.deepEqual(h.lines,['0.00s test (step 1)… 5.00s','5.00s test (step 2)…']);
    await h.finish('c',8);
    assert.equal(valueOrThrow(await running).succeeded,true);
    assert.deepEqual(h.lines,['0.00s test (step 1)… 5.00s','5.00s test (step 2)… 3.00s','Execution elapsed: 8.00s']);
});

test('partially blocked phase uses last real finish, not unrelated work; never-started phases have no fabricated duration',async()=>{
    const p=plan([candidate('bad','compile',1,1),candidate('good','compile',1,2),
        candidate('a','test',1,3,2),candidate('b','test',1,4,2),
        candidate('never','summary',1,5,3),candidate('long','other',1,6,4)],
        [edge('a','good','script'),edge('b','bad','script'),edge('never','bad','script')]);
    const h=harness(['bad','good','a','b','never','long'],['bad']);
    const running=runWithValidationProgress(p,h.visit,3,h.clock,h.output);
    await Promise.all([h.start('bad'),h.start('good'),h.start('long')]);
    await h.finish('bad',1);
    await h.finish('good',2);
    await h.start('a');
    await h.finish('a',3);
    assert.ok(h.lines.includes('2.00s compile: 2.00s'));
    assert.ok(!h.lines.some(line=>line.includes(' test:')));
    await h.finish('long',10);
    const result=valueOrThrow(await running);
    assert.equal(result.succeeded,false);
    assert.deepEqual(result.results.filter(r=>r.kind==='blocked').map(r=>r.id).sort(),['b','never']);
    assert.ok(h.lines.includes('10.00s test: 1.00s (1 blocked)'));
    assert.ok(h.lines.includes('10.00s other: 10.00s'));
    assert.ok(!h.lines.some(line=>line.includes(' summary')));
    assert.equal(h.lines.at(-1),'Execution elapsed: 10.00s');
});

test('repeated invocations of the same script step have distinct timings, even at a zero clock origin',async()=>{
    const p=plan([candidate('a','test',1,1,1),candidate('b','test',1,2,2)],[edge('b','a','script')]);
    const h=harness(['a','b']);
    const running=runWithValidationProgress(p,h.visit,1,h.clock,h.output);
    await h.start('a');await h.finish('a',0);
    await h.start('b');await h.finish('b',2);
    assert.equal(valueOrThrow(await running).succeeded,true);
    assert.deepEqual(h.lines,['0.00s test (step 1)… 0.00s','0.00s test (step 1) #2… 2.00s','Execution elapsed: 2.00s']);
});


test('overlapping phases put elapsed and labelled completions on separate lines without mixing them',async()=>{
    const p=plan([candidate('a','test',1,1),candidate('b','test',2,2)]);
    const h=harness(['a','b']);
    const running=runWithValidationProgress(p,h.visit,2,h.clock,h.output);
    await Promise.all([h.start('a'),h.start('b')]);
    assert.deepEqual(h.lines,['0.00s test (step 1)…','0.00s test (step 2)…']);
    await h.finish('a',0.21);
    await h.finish('b',2);
    assert.equal(valueOrThrow(await running).succeeded,true);
    assert.deepEqual(h.lines,['0.00s test (step 1)…','0.00s test (step 2)…',
        '0.21s test (step 1): 0.21s','2.00s test (step 2): 2.00s','Execution elapsed: 2.00s']);
});

test('line-oriented progress leaves room for other output',async()=>{
    const p=plan([candidate('a','compile',1,1)]);
    const h=harness(['a']);
    const visit:CommandVisitor=async(...args)=>{
        h.output('command details\n');
        return h.visit(...args);
    };
    const running=runWithValidationProgress(p,visit,1,h.clock,h.output,false);
    await h.start('a');
    await h.finish('a',3);
    assert.equal(valueOrThrow(await running).succeeded,true);
    assert.deepEqual(h.lines,['0.00s compile…','command details','3.00s compile: 3.00s','Execution elapsed: 3.00s']);
});


test('the most recently started phase can finish inline while an earlier phase is still running',async()=>{
    const p=plan([candidate('a','compile',1,1),candidate('b','test',1,2,2)]);
    const h=harness(['a','b']);
    const running=runWithValidationProgress(p,h.visit,2,h.clock,h.output);
    await Promise.all([h.start('a'),h.start('b')]);
    await h.finish('b',2);
    await h.finish('a',5);
    assert.equal(valueOrThrow(await running).succeeded,true);
    assert.deepEqual(h.lines,['0.00s compile…','0.00s test… 2.00s','5.00s compile: 5.00s','Execution elapsed: 5.00s']);
});

test('publication names steps, counts actual outcomes and retains wall time for partially blocked phases',async()=>{
    const p=plan([
        {...candidate('bad','preflight',1,1),stepName:'Check Git state'},
        {...candidate('a','publishPackages',2,2),stepName:'Upload packages'},
        {...candidate('b','publishPackages',2,3),stepName:'Upload packages'},
        {...candidate('c','publishPackages',2,4),stepName:'Upload packages'},
        {...candidate('never','cleanupRelease',1,5),stepName:'Clean artifacts'}
    ],[edge('c','bad','script'),edge('never','bad','script')]);
    const h=harness(['bad','a','b','c','never'],['bad']);
    const visit:CommandVisitor=async(...args)=>{
        const result=await h.visit(...args);
        return args[0].id==='b'?value({kind:'exited',code:5}):result;
    };
    const running=runWithValidationProgress(p,visit,3,h.clock,h.output,false,'publish');
    await Promise.all([h.start('bad'),h.start('a'),h.start('b')]);
    assert.deepEqual(h.lines,['0.00s Check Git state…','0.00s Upload packages… (3 commands)']);
    await h.finish('bad',1);
    await h.finish('a',3);
    await h.finish('b',5);
    const result=valueOrThrow(await running);
    assert.equal(result.succeeded,false);
    assert.deepEqual(h.lines,[
        '0.00s Check Git state…','0.00s Upload packages… (3 commands)',
        '1.00s Check Git state: 1.00s (0 passed, 1 failed)',
        '5.00s Upload packages: 5.00s (1 passed, 1 failed, 1 blocked)',
        'publish elapsed: 5.00s (1 passed, 2 failed, 2 blocked)'
    ]);
});

test('publication counts all successful members once and falls back to existing labels for unnamed steps',async()=>{
    const p=plan([candidate('a','preparePublish',1,1),candidate('b','preparePublish',1,2)]);
    const h=harness(['a','b']);
    const running=runWithValidationProgress(p,h.visit,2,h.clock,h.output,false,'preparePublish');
    await Promise.all([h.start('a'),h.start('b')]);
    await h.finish('a',1);
    await h.finish('b',4);
    assert.equal(valueOrThrow(await running).succeeded,true);
    assert.deepEqual(h.lines,['0.00s preparePublish… (2 commands)','4.00s preparePublish: 4.00s (2 passed)','preparePublish elapsed: 4.00s (2 passed)']);
});


test('large quiet publication phases give bounded live completion milestones, not one line per member',async()=>{
    const ids=Array.from({length:53},(_,i)=>String(i));
    const p=plan(ids.map((id,i)=>({...candidate(id,'publishPackages',1,i),stepName:'Upload packages'})));
    const h=harness(ids);
    const running=runWithValidationProgress(p,h.visit,1,h.clock,h.output,false,'publishPackages');
    for(const [i,id] of ids.entries()){
        await h.start(id);
        await h.finish(id,i+1);
        if(i===13)assert.deepEqual(h.lines,['0.00s Upload packages… (53 commands)','14.00s Upload packages: 14/53 finished']);
    }
    assert.equal(valueOrThrow(await running).succeeded,true);
    assert.deepEqual(h.lines,[
        '0.00s Upload packages… (53 commands)',
        '14.00s Upload packages: 14/53 finished',
        '28.00s Upload packages: 28/53 finished',
        '42.00s Upload packages: 42/53 finished',
        '53.00s Upload packages: 53.00s (53 passed)',
        'publishPackages elapsed: 53.00s (53 passed)'
    ]);
});
