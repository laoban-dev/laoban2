import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
const {releaseVersion,releaseTag,bumpVersion,releaseStages,setVersionState,parseVersionState,changeVersionState,encodeVersionState}=createRequire(import.meta.url)('../src/version');
test('release versions accept SemVer, reject malformed or ambiguous numeric identifiers',()=>{
    for(const v of ['0.0.0','2.0.0-alpha.1','1.2.3+001','1.0.0-0.abc-01','99999999999999999999.0.0'])assert.equal(releaseVersion(v).value,v);
    for(const v of ['','1','1.2','01.1.1','1.2.3-01','v1.2.3','1.2.3-','1.2.3+','1.2.3\n','1.2.3-foo..bar',' 1.2.3'])assert.ok(releaseVersion(v).errors,v);
});
test('major, minor and patch increments reset lower components and strip suffixes',()=>{
    for(const [mode,expected] of [['patch','1.2.4'],['minor','1.3.0'],['major','2.0.0']]){
        assert.equal(bumpVersion('1.2.3-rc.1+build',mode).value,expected);
        assert.equal(bumpVersion('1.2.3',mode).value,expected);
    }
    for(let a=0;a<5;a++)for(let b=0;b<5;b++)for(let c=0;c<5;c++){
        const v=[a,b,c].join('.');
        assert.equal(bumpVersion(v,'patch').value,[a,b,c+1].join('.'));
        assert.equal(bumpVersion(v,'minor').value,[a,b+1,0].join('.'));
        assert.equal(bumpVersion(v,'major').value,[a+1,0,0].join('.'));
    }
    assert.equal(bumpVersion('9007199254740992.0.0','major').value,'9007199254740993.0.0');
});

const get=r=>{assert.ok(!r.errors,r.errors?.join('; '));return r.value;};
const initial=version=>get(setVersionState(version));
const advance=(state,change)=>get(changeVersionState(state,change));
test('stage counters remember high water marks across arbitrary stage changes',()=>{
    let state=initial('2.0.0-alpha.1');
    const cases=[
        [{stage:'alpha'},'2.0.0-alpha.2',2,0,0],
        [{stage:'beta'},'2.0.0-beta.1',2,1,0],
        [{stage:'alpha'},'2.0.0-alpha.3',3,1,0],
        [{stage:'rc'},'2.0.0-rc.1',3,1,1],
        [{stage:'beta'},'2.0.0-beta.2',3,2,1],
        [{release:true},'2.0.0',3,2,1],
        [{stage:'rc'},'2.1.0-rc.1',0,0,1],
        [{bump:'minor',stage:'beta'},'2.2.0-beta.1',0,1,0],
        [{bump:'patch'},'2.2.1',0,0,0],
        [{bump:'major',stage:'alpha'},'3.0.0-alpha.1',1,0,0]
    ];
    for(const [command,version,alpha,beta,rc] of cases){
        const old=JSON.stringify(state);const next=advance(state,command);
        assert.equal(JSON.stringify(state),old);assert.deepEqual(next,{version,alpha,beta,rc});
        state=next;
    }
});
test('exact set updates high water only for same numeric base; downgrades and skips allowed',()=>{
    const original={version:'2.1.3-rc.2',alpha:5,beta:3,rc:2};
    const high=advance(original,{setVersion:'2.1.3-alpha.10+build'});
    assert.deepEqual(high,{version:'2.1.3-alpha.10+build',alpha:10,beta:3,rc:2});
    const lower=advance(high,{setVersion:'2.1.3-beta.1'});
    assert.deepEqual(lower,{version:'2.1.3-beta.1',alpha:10,beta:3,rc:2});
    assert.equal(advance(lower,{stage:'beta'}).version,'2.1.3-beta.4');
    assert.deepEqual(advance(lower,{setVersion:'2.0.0-alpha.4'}),{version:'2.0.0-alpha.4',alpha:4,beta:0,rc:0});
    assert.deepEqual(advance(original,{release:true}),{version:'2.1.3',alpha:5,beta:3,rc:2});
    assert.deepEqual(initial('1.0.0-dev.foo'),{version:'1.0.0-dev.foo',alpha:0,beta:0,rc:0});
});
test('algebraic laws: independent stage increments commute on counters, increment and release never lose counters; base bumps reset',()=>{
    const seeded={version:'2.1.3-alpha.4',alpha:4,beta:5,rc:6};
    const counters=({alpha,beta,rc})=>({alpha,beta,rc});
    for(const a of releaseStages)for(const b of releaseStages){
        const ab=advance(advance(seeded,{stage:a}),{stage:b});
        const ba=advance(advance(seeded,{stage:b}),{stage:a});
        assert.deepEqual(counters(ab),counters(ba));
        assert.deepEqual(counters(advance(ab,{release:true})),counters(ab));
    }
    let current=seeded;const seen=new Set();
    for(let i=0;i<250;i++){
        const stage=releaseStages[(i*13+Math.floor(i/7))%3];
        const next=advance(current,{stage});
        for(const k of releaseStages)assert.equal(next[k],current[k]+Number(k===stage));
        assert.ok(!seen.has(next.version));seen.add(next.version);
        assert.deepEqual(get(parseVersionState(next)),next);current=next;
    }
    for(const bump of ['major','minor','patch']){
        const plain=advance(current,{bump});
        assert.deepEqual(counters(plain),{alpha:0,beta:0,rc:0});
        for(const stage of releaseStages){
            const both=advance(current,{bump,stage});
            assert.equal(both.version,plain.version+'-'+stage+'.1');
            assert.deepEqual(counters(both),{...counters(plain),[stage]:1});
        }
    }
});
test('persisted state validation is strict and rejects overflow and impossible counters',()=>{
    const state={version:'1.0.0-beta.2',alpha:3,beta:2,rc:0};
    assert.deepEqual(get(parseVersionState(state)),state);
    assert.equal(new TextDecoder().decode(encodeVersionState(state)),'version: "1.0.0-beta.2"\nalpha: 3\nbeta: 2\nrc: 0\n');
    for(const input of [null,[],{}, {...state,alpha:-1},{...state,beta:1},{...state,rc:1.1},
        {...state,alpha:'3'},{...state,alpha:Number.MAX_SAFE_INTEGER+1},{...state,version:'01.1.1'},{...state,unknown:1}])
        assert.ok(parseVersionState(input).errors,JSON.stringify(input));
    assert.ok(changeVersionState({...state,alpha:Number.MAX_SAFE_INTEGER},{stage:'alpha'}).errors);
    for(const change of [{release:true,bump:'minor'},{setVersion:'1.0.0',stage:'alpha'},{setVersion:'invalid'}])
        assert.ok(changeVersionState(state,change).errors);
});

test('distribution tag classifies every valid prerelease, not build metadata or remembered counters',()=>{
    for(const base of ['0.0.0','2.0.0','9.8.7']){
        for(const suffix of ['','+build-with-dashes','+alpha.5'])
            assert.equal(releaseTag(base+suffix),'latest');
        for(const suffix of ['-alpha.1','-beta.2','-rc.3','-custom','-alpha.4+build'])
            assert.equal(releaseTag(base+suffix),'next');
    }
    const state=advance(initial('2.0.0-alpha.1'),{release:true});
    assert.equal(state.alpha,1);assert.equal(releaseTag(state.version),'latest');
    for(const bump of ['patch','minor','major'])
        assert.equal(releaseTag(advance(initial('2.0.0-rc.1'),{bump}).version),'latest');
});
