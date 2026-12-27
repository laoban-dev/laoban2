import {test} from 'node:test';
import assert from 'node:assert/strict';
import {taskPatches,resolutionLinks} from '../src/task-activity';
import type {TaskPatch,ResolutionLink} from '../src/task-activity';
import {attentionActions} from '../src/attention-actions';
import {recentRecoveries,recoveryStatus} from '../src/recent-recoveries';
import type {Verification} from '../src/attention';
import type {AttentionItem} from '../src';
import {parseManifest,commitMessage} from '../src';
import type {ChangeManifest,DeliveryHistoryRecord} from '../src';

test('numbers survive midnight, subsequent attempts and input order using only session records',()=>{
    const manifest=(id:string,attempt=1)=>({version:1,project:'@test/project',baseRevision:null,baseSnapshot:'base.zip',thread:{id:'review',title:'Review'},change:{id,attempt}});
    const rec=(session:string,id:string,attempt=1,patchNumber?:number):DeliveryHistoryRecord=>({
        session,started:session.slice(0,10)+'T00:00:00Z',completed:session.slice(0,10)+'T00:01:00Z',succeeded:false,commandsSucceeded:false,evidenceSucceeded:true,
        invocation:{},completionMetadata:{delivery:{filename:id+'.zip',manifest:manifest(id,attempt),patchCheck:false,patchNumber}}});
    const a=rec('2026-12-26-064-patch-receive','one'),b=rec('2026-12-27-064-patch-receive','two'),c=rec('2026-12-27-065-patch-receive','one',2,64);
    const original=taskPatches([a],parseManifest,'@test/project');assert.equal(original[0]?.number,64);
    const rows=taskPatches([c,b,a],parseManifest,'@test/project');
    assert.equal(rows.find(r=>r.session===a.session)?.number,64);assert.equal(rows.find(r=>r.session===c.session)?.number,64);
    assert.notEqual(rows.find(r=>r.session===b.session)?.number,64);
    assert.deepEqual(taskPatches([a,b,c],parseManifest,'@test/project'),rows);
    assert.deepEqual(rows.map(r=>r.session),[c.session,b.session,a.session]);
});

test('resolution references identify exact failure sessions and are reserved commit trailers',()=>{
    const base={version:1,project:'@test/project',baseRevision:'a'.repeat(40),thread:{id:'technical-debt',title:'Technical debt'},change:{id:'fix-archive',attempt:1}};
    const r={number:64,session:'2026-12-26-064-patch-receive',key:'technical-debt/fix-archive'};
    const m=parseManifest({...base,resolves:[r]});
    assert.deepEqual(m.resolves,[r]);
    assert.match(commitMessage({manifest:m,message:'fix: correction'}),/Resolves: 64 2026-12-26-064-patch-receive technical-debt\/fix-archive\n$/);
    for(const resolves of [[64],null,[r,r],[{...r,number:0}],[{...r,session:'../bad'}],[{...r,key:'x/y\nResolves: bad'}],[{...r,unexpected:true}]])
        assert.throws(()=>parseManifest({...base,resolves}),/resolves/);
    assert.throws(()=>commitMessage({manifest:m,message:'fix: forged\n\nResolves: 64'}),/reserved/);
});

test('a stale passing response, inconclusive check or later definitive failure never verifies a resolution',async()=>{
    const target={number:64,session:'2026-12-26-064-patch-receive',key:'review/first'};
    const baseline=parseManifest({version:1,project:'@test/project',baseRevision:'a'.repeat(40),thread:{id:'review',title:'Review'},change:{id:'first',attempt:1}});
    const original:TaskPatch={...target,filename:'first.zip',manifest:baseline,state:'rebase required',started:'2026-12-26T12:00:00Z',completed:'2026-12-26T12:01:00Z'};
    const response:TaskPatch={key:'review/repair',number:65,session:'2026-12-26-065-patch-receive',manifest:{...baseline,change:{id:'repair',attempt:1},resolves:[target]},
        filename:'repair.zip',revision:'b'.repeat(40),state:'verified',started:'2026-12-26T12:02:00Z',completed:'2026-12-26T12:03:00Z'};
    const revision=response.revision!;
    const passed={revision,state:'passed' as const},failed={revision,state:'failed' as const};
    assert.equal((await resolutionLinks([response,original],[],[],[passed],async()=>false))[0]?.state,'revision not reachable');
    assert.equal((await resolutionLinks([response,original],[],[],[],async()=>true))[0]?.state,'received — verification inconclusive');
    assert.equal((await resolutionLinks([response,original],[],[],[failed,passed],async()=>true))[0]?.state,'received — check failed');
    assert.equal((await resolutionLinks([response,original],[],[],[passed],async()=>true))[0]?.state,'verified');
    assert.equal((await resolutionLinks([response],[],[],[passed],async()=>true))[0]?.state,'unmatched reference');
});

test('action projection folds only exact current responses including running checks; unmatched references do not hide failures',()=>{
    const original:AttentionItem={filename:'old.zip',thread:'review',change:'first',attempt:1,key:'review/first',number:66,session:'s1',state:'check failed'};
    const response:AttentionItem={filename:'response.zip',thread:'review',change:'repair',attempt:1,key:'review/repair',number:67,session:'s2',state:'check running'};
    const manifest:ChangeManifest={version:1,project:'@test/project',baseRevision:null,baseSnapshot:'base.zip',thread:{id:'review',title:'Review'},change:{id:'repair',attempt:1}};
    const link:ResolutionLink={target:{number:66,session:'s1',key:'review/first'},response:{manifest,filename:response.filename,number:67,session:'s2',state:'check running'},state:'received — check running'};
    const view=attentionActions([original,response],[link]);
    assert.equal(view.inProgress.length,1);
    assert.deepEqual(view.inProgress[0]?.resolves,[66]);
    assert.equal(view.needsResolution.length,0);
    assert.equal(attentionActions([original,response],[{...link,state:'unmatched reference'}]).needsResolution.length,1);
    assert.equal(attentionActions([original,response],[{...link,response:{...link.response,session:'stale'}}]).needsResolution.length,1);
    assert.equal(attentionActions([original],[link]).needsResolution.length,1);
});

test('recovery uses exact explicit links or ancestry evidence and never marks a stale or unrelated pass as a fix',async()=>{
    const a='a'.repeat(40),b='b'.repeat(40),c='c'.repeat(40),d='d'.repeat(40);
    const patch=(number:number,revision:string,state:string):TaskPatch=>({key:'review/'+number,number,session:'s'+number,filename:number+'.zip',revision,state,started:null,completed:null});
    const red=patch(65,a,'check failed'),green=patch(69,b,'verified'),unrelated=patch(70,c,'verified');
    const ev=(revision:string,state:Verification['state'],session:string):Verification=>({revision,state,session});
    const graph=new Set([a+b,a+d,b+d,c+d]),isAncestor=async(x:string,y:string)=>graph.has(x+y);
    const evidence=[ev(c,'passed','s70'),ev(b,'passed','s69'),ev(a,'failed','s65')];
    const recovered=await recentRecoveries([unrelated,green,red],evidence,[],d,isAncestor);
    assert.equal(recovered.length,1);assert.equal(recoveryStatus(recovered[0]!), 'check failed → green at #69');
    assert.equal((await recentRecoveries([unrelated,green,red],[ev(b,'failed','newer'),...evidence],[],d,isAncestor)).length,0);
    assert.equal((await recentRecoveries([unrelated,green,red],evidence,[],c,isAncestor)).length,0);
    const rechecked=await recentRecoveries([{...red,state:'verified'}],[ev(a,'passed','retry'),ev(a,'failed','s65')],[],a,isAncestor);
    assert.equal(rechecked[0]?.proof.session,'retry');assert.equal(rechecked[0]?.failureSession,'s65');
    const parallel=await recentRecoveries([green,red],[ev(a,'failed','s65'),ev(b,'passed','s69')],[],d,isAncestor);
    assert.equal(parallel[0]?.proof.number,69);
});

test('recent recoveries are limited after ordering by verification completion, not patch or receipt number',async()=>{
    const a='a'.repeat(40),b='b'.repeat(40),head='c'.repeat(40);
    const patch=(number:number,revision:string):TaskPatch=>({key:'review/'+number,number,session:'receipt-'+number,filename:number+'.zip',revision,state:'check failed',started:null,completed:null});
    const older=patch(99,a),newer=patch(5,b);
    const evidence:Verification[]=[
        {revision:a,state:'passed',session:'late',completed:'2026-12-27T12:00:00Z'},
        {revision:b,state:'passed',session:'early',completed:'2026-12-27T11:00:00Z'},
        {revision:b,state:'failed',session:newer.session,completed:'2026-12-27T10:00:00Z'},
        {revision:a,state:'failed',session:older.session,completed:'2026-12-27T09:00:00Z'},
    ];
    const result=await recentRecoveries([newer,older],evidence,[],head,async(x,y)=>x===y||y===head,1);
    assert.equal(result[0]?.patch.number,99);
});

test('recoveries with the same proof are grouped in session order, not ID order; standalone checks do not blame HEAD',async()=>{
    const patch=(number:number,revision:string,session:string):TaskPatch=>({key:'review/'+number,number,session,filename:number+'.zip',revision,state:'check failed',started:null,completed:null});
    const a=patch(99,'a','old'),b=patch(5,'b','newer'),c=patch(7,'c','newest');
    const evidence:Verification[]=[
        {revision:'head',session:'pass',state:'passed',completed:'2026-12-27T12:00:00Z'},
        {revision:'c',session:'standalone-check',state:'failed'},
        {revision:'b',session:b.session,state:'failed'},
        {revision:'a',session:a.session,state:'failed'},
    ];
    const result=await recentRecoveries([c,b,a],evidence,[],'head',async(x,y)=>x===y||y==='head');
    assert.deepEqual(result.map(r=>r.patch.number),[5,99]);
    assert.deepEqual(result.map(r=>r.proof.session),['pass','pass']);
});

test('an incorrect number, key or session cannot close a failure even with a passing response',async()=>{
    const target={number:17,session:'original',key:'review/first'};
    const manifest:ChangeManifest={version:1,project:'@test/project',baseRevision:null,baseSnapshot:'base.zip',thread:{id:'review',title:'Review'},change:{id:'first',attempt:1}};
    const original:TaskPatch={...target,manifest,filename:'old.zip',state:'rebase required',started:null,completed:null};
    const response:TaskPatch={...original,session:'replacement',revision:'b'.repeat(40),filename:'new.zip',state:'verified',manifest:{...manifest,change:{id:'first',attempt:2},resolves:[target]}};
    const originalItem:AttentionItem={...target,thread:'review',change:'first',attempt:1,filename:original.filename,state:'rebase required'};
    const evidence:Verification[]=[{revision:response.revision!,session:'replacement',state:'passed'}];
    for(const wrong of [{...target,number:18},{...target,key:'review/other'},{...target,session:'unknown'}]){
        const links=await resolutionLinks([{...response,manifest:{...response.manifest!,resolves:[wrong]}},original],[],[],evidence,async()=>true);
        assert.equal(links[0]?.state,'unmatched reference');
        assert.equal(attentionActions([originalItem],links).needsResolution[0]?.number,17);
    }
    const links=await resolutionLinks([response,original],[],[],evidence,async()=>true);
    assert.equal(links[0]?.state,'verified');
    assert.equal(links[0]?.response.number,target.number);
    assert.deepEqual(links[0]?.target,target);
});
