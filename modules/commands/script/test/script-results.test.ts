import {test} from 'node:test';
import assert from 'node:assert/strict';
import {posix,win32} from 'node:path';
import {collectReports,prepareReports} from '../src/script-results';
import type {ReportAccess,ReportTarget} from '../src/script-results';
import type {ObservationStore,StatusRecord,ProfileRecord} from '@laoban/session';
import type {ExecutionResult,OutputSink} from '@laoban/execution';
import type {ErrorsOr} from '@laoban/errors';
import {value,errors} from '@laoban/errors';

const finishedAt='2026-12-28T10:00:00.000Z';
const clock={currentTime:()=>new Date(finishedAt),monotonicNanoseconds:()=>0};
const success=value<ExecutionResult>({kind:'completed'});
const failure=value<ExecutionResult>({kind:'exited',code:1});
const root='/project';
type JqDefinition=Extract<ReportTarget['definition'],{extractor:'jq'}>;
const target=(file:string,overrides:Partial<JqDefinition>={}):ReportTarget=>({
    directory:root,ownerDirectory:'module-owner',archiveRoot:root,
    identity:{session:'s',instance:file,invocation:'check',script:'test',step:1,directory:'m'},
    definition:{scope:'module',file,extractor:'jq',extract:'{status: .ok}',...overrides}
});
function fixture(initial:Record<string,string>={}){
    const files=new Map(Object.entries(initial).map(([file,text])=>[root+'/'+file,text]));
    const dirs=new Set([root,root+'/.laoban']);
    const events:string[]=[],status:StatusRecord[]=[],profile:ProfileRecord[]=[],incomplete:string[]=[],output:string[]=[];
    const access:ReportAccess={
        paths:{...posix,windowsIsAbsolute:win32.isAbsolute},
        inspect:async p=>files.has(p)?'file':dirs.has(p)?'directory':undefined,
        list:async()=>[],
        mkdir:async p=>{dirs.add(p);events.push('mkdir:'+p);},
        remove:async p=>{files.delete(p);events.push('remove:'+p);},
        copy:async (from,to)=>{events.push('copy:'+from+'->'+to);assert.ok(files.has(from));files.set(to,files.get(from)!);},
        read:async()=>{throw Error('unexpected stream read');},
        readText:async p=>{events.push('read:'+p);return files.get(p)!;}
    };
    const store:ObservationStore={
        appendStatus:async (r,owner)=>{assert.equal(owner,'module-owner');status.push(r);events.push('status:'+r.instance);},
        appendProfile:async (r,owner)=>{assert.equal(owner,'module-owner');profile.push(r);events.push('profile:'+r.instance);}
    };
    const sink:OutputSink=chunk=>{output.push(new TextDecoder().decode(chunk.content));events.push('output');};
    const collect=(reports:readonly ReportTarget[],command:ErrorsOr<ExecutionResult>=success)=>
        collectReports(access,store,clock,reports,command,sink,r=>events.push('callback:'+r.instance),s=>incomplete.push(s));
    return {files,dirs,events,status,profile,incomplete,output,access,store,sink,collect};
}

test('collects all extractors before archiving shared reports, retaining last archive target',async()=>{
    const f=fixture({'result.json':'{"ok":true,"ms":1}'});
    const first=target('result.json',{archive:'.laoban/results/first.json'});
    const second=target('result.json',{archive:'.laoban/results/last.json',extract:'{status: .ok, profile: {durationMs: .ms}}'});
    assert.deepEqual(await f.collect([first,second]),[]);
    assert.deepEqual(f.events,['read:/project/result.json','status:result.json','callback:result.json','output',
        'read:/project/result.json','status:result.json','callback:result.json','profile:result.json','output',
        'mkdir:/project/.laoban/results','copy:/project/result.json->/project/.laoban/results/last.json','remove:/project/result.json']);
    assert.deepEqual(f.status.map(r=>r.succeeded),[true,true]);
    assert.equal(f.profile[0]?.durationNs,1000000);
    assert.equal(f.files.get(root+'/.laoban/results/last.json'),'{"ok":true,"ms":1}');
    assert.equal(f.files.has(root+'/result.json'),false);
});

test('missing, malformed and invalid reports retain distinct evidence on successful and failed producers',async()=>{
    for(const command of [success,failure,errors('dispatch failed')]){
        const f=fixture({'broken.json':'not json','invalid.json':'{"ok":"yes"}','failed.json':'{"ok":false}'});
        const evidence=await f.collect([target('required.json'),target('optional.json',{optional:true}),
            target('broken.json',{archive:'.laoban/results/broken.json'}),target('invalid.json'),target('failed.json')],command);
        const passed=command===success;
        assert.deepEqual(f.incomplete,[ 'm/required.json: report missing (no observation recorded)',
            ...(!passed?['m/optional.json: report missing (no observation recorded)']:[]),
            'm/broken.json: report incomplete or invalid (no observation recorded)']);
        assert.deepEqual(f.status.map(r=>[r.instance,r.succeeded]),[['failed.json',false]]);
        assert.equal(f.profile.length,0);
        assert.equal(evidence.some(e=>e.includes('required.json: report missing')),passed);
        assert.equal(evidence.some(e=>e.includes('broken.json: Invalid JSON report')),passed);
        assert.equal(evidence.some(e=>e.includes('report indicates failure despite successful command')),passed);
        assert.ok(evidence.includes('m/invalid.json: invalid result observation fields'));
        assert.equal(evidence.length,passed?4:1);
        assert.match(f.output.join(''),/not json/);
        assert.equal(f.files.get(root+'/.laoban/results/broken.json'),'not json');
    }
});

test('failed archival copies retain the producer report and later archives continue',async()=>{
    const f=fixture({'a.json':'{"ok":true}','b.json':'{"ok":true}','c.json':'{"ok":true}'});
    const copy=f.access.copy;
    const access:ReportAccess={...f.access,copy:async (from,to)=>{
        if(from===root+'/a.json')throw Error('copy blocked');
        await copy(from,to);
    }};
    f.dirs.add(root+'/.laoban/results');
    f.files.set(root+'/.laoban/results/b.json','existing archive');
    const reports=['a','b','c'].map(name=>target(name+'.json',{archive:'.laoban/results/'+name+'.json'}));
    const evidence=await collectReports(access,f.store,clock,reports,success,f.sink);
    assert.deepEqual(evidence,['m/a.json: archive report error copy blocked','Archive already exists: /project/.laoban/results/b.json']);
    assert.equal(f.files.has(root+'/a.json'),true);
    assert.equal(f.files.has(root+'/b.json'),true);
    assert.equal(f.files.get(root+'/.laoban/results/b.json'),'existing archive');
    assert.equal(f.files.has(root+'/c.json'),false);
    assert.equal(f.files.has(root+'/.laoban/results/c.json'),true);
    assert.equal(f.status.length,3);
});

test('recording failure does not fabricate further observations, prevent archival or stop later reports',async()=>{
    const f=fixture({'a.json':'{"ok":true,"ms":3}','b.json':'{"ok":true}'});
    const store:ObservationStore={...f.store,appendStatus:async (r,owner)=>{
        if(r.instance==='a.json')throw Error('store blocked');
        await f.store.appendStatus(r,owner);
    }};
    const reports=[target('a.json',{archive:'.laoban/results/a.json',extract:'{status: .ok, profile: {durationMs: .ms}}'}),target('b.json')];
    const evidence=await collectReports(f.access,store,clock,reports,success,f.sink);
    assert.deepEqual(evidence,['m/a.json: collect report error store blocked']);
    assert.deepEqual(f.status.map(r=>r.instance),['b.json']);
    assert.equal(f.profile.length,0);
    assert.deepEqual(f.output,['m/b.json: passed \n']);
    assert.equal(f.files.has(root+'/.laoban/results/a.json'),true);
});

test('preparation validates all selected targets before removing any managed report',async()=>{
    const f=fixture({'a.json':'old','b.json':'old'});
    const a=target('a.json',{clean:{file:'a.json'}});
    const b=target('b.json',{archive:'outside.json'});
    assert.deepEqual(await prepareReports(f.access,[a,b]),{errors:['Archive must be beneath .laoban/results']});
    assert.equal(f.files.get(root+'/a.json'),'old');
    assert.equal(f.events.length,0);
});
