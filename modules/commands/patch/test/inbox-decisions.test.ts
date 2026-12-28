import {test} from 'node:test';
import assert from 'node:assert/strict';
import {commitMessage} from '../src/delivery/commit-trailers';
import type {Package} from '../src/delivery/package';
import type {Candidate} from '../src/inbox/candidate';
import {decideReceive,eligibleDeliveries,groupArrivals,matchHistory,matchLegacySubject,mergeCandidate,preferLatestAttempts,relevant,selectDelivery} from '../src/inbox/decisions';

const rev='a'.repeat(40);
function candidate(path:string,id:string,attempt=1,project='@test/project'):Candidate & {manifest:Package['manifest'];pkg:Package}{
    const manifest:Package['manifest']={version:1,project,baseRevision:rev,thread:{id:'task',title:'Task'},change:{id,attempt}};
    const pkg:Package={path,manifest,message:'fix: '+id,patch:new Uint8Array([1,2])};
    return {path,manifest,pkg,state:'new',subject:pkg.message};
}

test('history recognises exact delivery before supersession and never guesses from subject',()=>{
    const base=candidate('a.zip','first'),replacement=candidate('b.zip','replacement');
    const superseder={revision:'b'.repeat(40),message:commitMessage({...replacement.pkg,manifest:{...replacement.manifest,supersedes:['task/first']}})};
    const integrated={revision:rev,message:commitMessage(base.pkg)};
    assert.deepEqual(matchHistory(base,[superseder,integrated]),{...base,state:'committed',matchedCommit:{revision:rev,subject:'fix: first',evidence:'delivery-id'}});
    assert.deepEqual(matchHistory(base,[superseder]),{...base,state:'superseded',reason:'Superseded by an integrated delivery',matchedCommit:{revision:superseder.revision,subject:'fix: replacement',evidence:'supersedes'}});
    assert.equal(matchHistory(base,[{revision:rev,message:base.pkg.message}]),undefined);
    assert.equal(matchLegacySubject('fix: first',[integrated]),undefined);
    const legacy={revision:rev,message:'feat(scope): FIRST'};
    assert.deepEqual(matchLegacySubject('fix: first',[legacy]),legacy);
    assert.equal(matchLegacySubject('fix: first',[legacy,{...legacy,revision:'c'.repeat(40)}]),undefined);
});

test('candidate reduction preserves order, project identity and ambiguous newest attempts',()=>{
    const old=candidate('old.zip','first'),latest=candidate('new.zip','first',2),duplicate=candidate('duplicate.zip','first',2);
    const other=candidate('other.zip','first',1,'@other/project');
    const rows=preferLatestAttempts([latest,old,duplicate,other]);
    assert.deepEqual(rows,[latest,{...old,state:'superseded'},duplicate,other]);
    assert.deepEqual(relevant(rows,{}),[latest,duplicate,other]);
    assert.deepEqual(eligibleDeliveries(rows),[latest,duplicate,other]);
    assert.deepEqual(selectDelivery([latest,duplicate],undefined),latest);
    const different={...duplicate,pkg:{...duplicate.pkg,patch:new Uint8Array([99,2])}};
    assert.throws(()=>selectDelivery([latest,different],undefined),{message:'Different packages claim the same change and attempt; select one with --file'});
    assert.deepEqual(selectDelivery([latest,different],latest.path),latest);
    assert.equal(selectDelivery([],undefined),undefined);
});

test('arrival grouping retains newest attempt and repositions its group at its arrival',()=>{
    const oldest=candidate('old.zip','first'),middle=candidate('middle.zip','second'),newest=candidate('new.zip','first',2);
    const duplicate=candidate('duplicate.zip','first',2);
    const malformed={path:'malformed.zip',reason:'bad manifest'};
    const {groups,invalid}=groupArrivals([duplicate,newest,malformed,middle,oldest],'@test/project');
    assert.deepEqual([...groups.entries()],[['task/second',[middle]],['task/first',[newest,duplicate]]]);
    assert.deepEqual(invalid,[{path:'malformed.zip',state:'invalid',reason:'bad manifest'}]);
});

test('merge assessment preserves evidence and exact conflict diagnostic',()=>{
    const base=candidate('a.zip','first');
    assert.deepEqual(mergeCandidate(base,{kind:'unchanged'},'direct failure'),{...base,state:'present',reason:'Three-way merge produces no change'});
    const merged={kind:'merged' as const,patch:new Uint8Array([4]),tree:rev,alreadyPresent:['present.ts']};
    assert.deepEqual(mergeCandidate(base,merged,'direct failure'),{...base,state:'new',merged,alreadyPresent:['present.ts'],reason:'Concurrent changes can be merged automatically'});
    assert.deepEqual(mergeCandidate(base,{kind:'failed',problem:'conflict',conflicts:['broken.ts'],alreadyPresent:['present.ts']},'direct failure'),{
        ...base,state:'conflict',conflicts:['broken.ts'],alreadyPresent:['present.ts'],reason:'Three-way merge: conflict\nAlready present (not conflicts): present.ts'
    });
    assert.equal(mergeCandidate(base,{kind:'failed',problem:'conflict',conflicts:[]},'direct failure').reason,'direct failure\nThree-way merge: conflict');
});

test('receive distinguishes historical evidence from unresolved diagnosis and blockers',()=>{
    const historical:Candidate['state'][]=['committed','superseded','already-applied','ignored','wrong-project'];
    const rows=historical.map(state=>({path:state+'.zip',state}));
    assert.deepEqual(decideReceive(rows,{}),{kind:'skip',notices:[]});
    assert.deepEqual(decideReceive(rows,{full:true}),{kind:'skip',notices:rows});
    assert.deepEqual(decideReceive([rows[2]!],{file:'legacy.zip'}),{kind:'skip',notices:[rows[2]!]});
    assert.deepEqual(decideReceive([rows[4]!],{file:'wrong.zip'}),{kind:'failure',notices:[rows[4]!]});
    const likely:Candidate={path:'likely.zip',state:'likely-applied'};
    assert.deepEqual(decideReceive([...rows,likely],{}),{kind:'attention',notices:[likely]});
    for(const state of ['blocked','applied','invalid'] as const){
        const blocker:Candidate={path:state+'.zip',state};
        assert.deepEqual(decideReceive([...rows,blocker],{}),{kind:'failure',notices:[blocker]});
    }
    for(const state of ['present','closed-thread'] as const){
        const row:Candidate={path:state+'.zip',state};
        assert.deepEqual(decideReceive([...rows,row],{}),{kind:'attention',notices:[row]});
        assert.deepEqual(decideReceive([row],{file:row.path}),{kind:state==='present'?'attention':'failure',notices:[row]});
    }
    for(const state of ['new','conflict'] as const){
        const next:Candidate={path:state+'.zip',state};
        assert.deepEqual(decideReceive([...rows,next],{}),{kind:'receive',eligible:[next],notices:[]});
    }
    assert.deepEqual(decideReceive([],{}),{kind:'skip',notices:[]});
});
