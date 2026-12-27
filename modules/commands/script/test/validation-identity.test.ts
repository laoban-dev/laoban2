import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import type {ReadyCandidate,PlannedReport} from '@laoban/script-runner';
import {validationIdentity} from '../src/validation-identity';

const digest=(s:string)=>createHash('sha256').update(s).digest('hex');
const candidate=(root:string):ReadyCandidate=>({
    id:'instance',group:1,rootScript:'check',path:[{script:'test',step:2}],step:1,target:{scope:'workspace',module:null},
    members:['b','a'],singleton:false,linksOrder:false,action:{kind:'ready',executor:'shell',command:'pnpm test',directory:root,
        stopOnError:true,status:true,validationMembers:['b','a']}
});
const report=(root:string):PlannedReport=>({index:1,module:'a',directory:root+'/a',definition:{scope:'modules',
    file:'test-results.json',extractor:'jq',extract:'{status: .success}',archive:'.laoban/results/a.json'}});
const relative=(root:string)=>(path:string)=>path.slice(root.length).replace(/^\//,'')||'.';
test('definition identity excludes session, partition number, workspace location and archive destination',()=>{
    const a=candidate('/local'),b={...candidate('/worker'),group:5,id:'different'};
    const r=report('/local'),s=report('/worker');
    assert.equal(validationIdentity(a,relative('/local'),digest),validationIdentity(b,relative('/worker'),digest));
    assert.equal(validationIdentity(a,relative('/local'),digest,r),validationIdentity(b,relative('/worker'),digest,
        {...s,index:4,definition:{...s.definition,archive:'.laoban/results/alternate.json'}}));
    assert.notEqual(validationIdentity(a,relative('/local'),digest),validationIdentity(a,relative('/local'),digest,r));
});
test('module report contract is independent of command and selection, but sensitive to scope and extraction',()=>{
    const c=candidate('/local'),r=report('/local'),rel=relative('/local');
    const original=validationIdentity(c,rel,digest,r);
    assert.notEqual(original,validationIdentity({...c,step:2},rel,digest,r));
    assert.match(original,/^v2:/);
    assert.equal(original,validationIdentity({...c,group:9,members:['a'],target:{scope:'module',module:'a'},action:{...c.action,command:'pnpm --filter a test',validationMembers:['a']}},rel,digest,r));
    assert.notEqual(original,validationIdentity(c,rel,digest,{...r,module:'b'}));
    assert.notEqual(original,validationIdentity(c,rel,digest,{...r,directory:'/local/b'}));
    assert.notEqual(validationIdentity(c,rel,digest),validationIdentity({...c,action:{...c.action,command:'pnpm --filter a test'}},rel,digest));
    const workspace={...r,module:null};
    assert.notEqual(validationIdentity(c,rel,digest,workspace),validationIdentity({...c,action:{...c.action,command:'pnpm --filter a test'}},rel,digest,workspace));
    assert.notEqual(original,validationIdentity(c,rel,digest,{...r,definition:{...r.definition,extractor:'jq',extract:'{status: .passed}'}}));
    assert.notEqual(original,validationIdentity(c,rel,digest,{...r,definition:{...r.definition,file:'other.json'}}));
    assert.notEqual(validationIdentity(c,rel,digest),validationIdentity({...c,action:{...c.action,validationMembers:['a']}},rel,digest));
    assert.equal(validationIdentity(c,rel,digest),validationIdentity({...c,action:{...c.action,validationMembers:['a','b']}},rel,digest));
});
