import {createRequire} from 'node:module';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {runHistory} from '../test-support/history-fixture.mjs';
const {renderMetrics}=createRequire(import.meta.url)('../src/history-command');
const old={schemaVersion:1,session:'2000-01-01-001-check',instance:'old',invocation:'check',script:'test',step:1,directory:'modules/a',
    attribution:{project:'fixture',module:'a',component:null},finishedAt:'2000-01-01T10:00:00Z',succeeded:true,exitCode:0,errors:[],warnings:[],
    metrics:{tests:999,passed:999,suites:99}};

test('generic metrics presentation keeps missing values blank and preserves machine-readable durations',()=>{
    const records=[old,{...old,session:'2026-12-24-001-check',instance:'new',directory:'modules/b',metrics:{files:4,tests:0}}];
    const session=records[1].session;
    const json=JSON.parse(renderMetrics('/root',{json:true},session,records,[]));
    assert.equal(json.rows.length,1);assert.equal(json.rows[0].metrics.tests,0);assert.equal(json.rows[0].durationNs,null);
    assert.deepEqual(json.totals[0].metrics,{files:4,tests:0});
    assert.doesNotMatch(renderMetrics('/root',{},session,records,[]),/999|modules\/a/);
    assert.match(renderMetrics('/root',{},'none',records,[]),/No recorded metrics/);
});

test('metrics table right-aligns dynamic numeric columns, missing cells, durations and totals',()=>{
    const session='2026-12-24-001-check';
    const a={...old,session,instance:'a',metrics:{tests:7,passed:6,failed:1,score:-1.25}};
    const b={...old,session,instance:'b',directory:'modules/b',attribution:{...old.attribution,module:'b'},metrics:{tests:120,passed:120,score:3}};
    const execution={...old,session,instance:'exec',directory:'.',attribution:{...old.attribution,module:null},metrics:undefined};
    const [sessionTitle,gitTitle,header,...lines]=renderMetrics('/root',{},session,[a,b,execution],[
        {...a,durationNs:9000000},{...b,durationNs:12340000000},{...execution,durationNs:20000000000}
    ]).trimEnd().split('\n');
    assert.equal(sessionTitle,'Session: '+session);assert.equal(gitTitle,'Git: not recorded');
    assert.deepEqual(lines.slice(-2),[sessionTitle,gitTitle]);
    const row=directory=>lines.find(line=>line.startsWith(directory));
    const right=(line,column,value)=>{
        const end=header.indexOf(column)+column.length;
        assert.equal(line.slice(end-value.length,end),value,column+' on '+line);
    };
    for(const [directory,tests,passed,score,duration] of [
        ['modules/a','7','6','-1.25','0.01s'],['modules/b','120','120','3','12.34s'],
        ['TOTAL','127','126','1.75','12.35s']
    ]){
        const line=row(directory);assert.ok(line);
        right(line,'tests',tests);right(line,'passed',passed);right(line,'score',score);right(line,'TIME',duration);
    }
    right(row('modules/a'),'failed','1');right(row('TOTAL'),'failed','1');
    right(row('modules/b'),'failed','      ');
    right(row('.'),'tests','     ');right(row('.'),'TIME','20.00s');
});

test('mixed scripts keep compact tables and scoped families pivot without losing zeros or identity',()=>{
    const session='2026-12-25-011-check';
    const metric=(instance,script,metrics,scope='module',directory='modules/some/long/path/to/a/module')=>({
        ...old,session,instance,script,metrics,directory,attribution:{...old.attribution,module:scope==='workspace'?null:instance}
    });
    const policies=['components','hexagonal','no-classes','no-implementation-inheritance'];
    const scopes=['@workspace','cli','configuration','execution','foundation','workspace'];
    const architecture=Object.fromEntries(policies.flatMap(p=>scopes.map(scope=>[
        'architecture.'+p+'.'+scope,p==='hexagonal'?({cli:10,configuration:13,execution:11}[scope]??0):0
    ])));
    const records=[
        metric('compile','compile',{compileErrors:0,files:10278}),
        metric('q','qualityCheck',architecture,'workspace','.'),
        metric('exec','qualityCheck',undefined,'workspace','.'),
        metric('test','test',{tests:806,passed:804,failed:0,skipped:2,todo:0,cancelled:0,suites:28})
    ];
    const text=renderMetrics('/root',{},session,records,[]);
    const lines=text.trimEnd().split('\n');
    assert.ok(lines.every(line=>line.length<160),text);
    const headers=lines.filter(line=>line.startsWith('DIRECTORY'));
    assert.equal(headers.length,3);
    assert.match(headers[0],/compileErrors.*files/);assert.doesNotMatch(headers[0],/tests|architecture/);
    assert.doesNotMatch(headers[1],/compileErrors|tests|architecture/);
    assert.match(headers[2],/tests.*passed.*failed.*skipped/);assert.doesNotMatch(headers[2],/compileErrors|architecture/);
    assert.match(text,/qualityCheck \/ workspace \/ \. \(also TOTAL \(1\)\) — architecture/);
    assert.equal(lines.filter(line=>line.includes('— architecture')).length,1);
    const matrixHeader=lines.find(line=>line.startsWith('SCOPE'));
    assert.ok(matrixHeader);
    assert.match(matrixHeader,/components.*hexagonal.*no-classes.*no-implementation-inheritance/);
    for(const [scope,actual] of [['@workspace',0],['cli',10],['configuration',13],['execution',11],['foundation',0],['workspace',0]]){
        const row=lines.find(line=>line.startsWith(scope+' '));
        assert.deepEqual(row.trim().split(/\s+/),[scope,'0',String(actual),'0','0']);
    }
    assert.doesNotMatch(text,/architecture\.hexagonal/);
    // Machine output still has the full unchanged metric keys and totals.
    const json=JSON.parse(renderMetrics('/root',{json:true},session,records,[]));
    assert.deepEqual(json.rows.find(r=>r.kind==='metrics'&&r.script==='qualityCheck').metrics,architecture);
    assert.deepEqual(json.totals.find(r=>r.script==='qualityCheck').metrics,architecture);
});

test('arbitrary qualified metrics preserve dots within scopes, blanks and separate cumulative totals',()=>{
    const session='2026-12-25-011-check';
    const record=(module,metrics)=>({...old,session,instance:module,directory:'modules/'+module,attribution:{...old.attribution,module},metrics});
    const records=[
        record('a',{'other.count.module.a':0,'other.size.module.b':-1.25}),
        record('b',{'other.count.module.a':4,'other.size.module.a':2,'future.check.x':7})
    ];
    const text=renderMetrics('/root',{},session,records,[]);
    const lines=text.trimEnd().split('\n');
    assert.match(text,/test \/ module \/ modules\/a — other/);
    assert.match(text,/test \/ module \/ TOTAL \(2\) — other/);
    assert.match(text,/test \/ module \/ modules\/b — future/);
    const first=lines.indexOf('test / module / modules/a — other');
    const [,header,a,b]=lines.slice(first,first+4);
    const col=(line,name)=>line.slice(header.indexOf(name),header.indexOf(name)+name.length).trim();
    assert.equal(col(a,'count'),'0');assert.equal(col(a,'size'),'');
    assert.equal(col(b,'count'),'');assert.match(b,/^module\.b\s+-1.25$/);
    const total=lines.indexOf('test / module / TOTAL (2) — other');
    assert.match(lines[total+2],/^module\.a\s+4\s+2$/);assert.match(lines[total+3],/^module\.b\s+-1.25$/);
});

test('metrics --clip tees exact text or JSON once, with filters, and preserves output on clipboard failure',async t=>{
    const root=await mkdtemp(join(tmpdir(),'laoban-metric-clip-'));t.after(()=>rm(root,{recursive:true,force:true}));
    await mkdir(join(root,'.laoban'));await writeFile(join(root,'.laoban','laoban.yaml'),'not read: [');
    const session='2026-12-25-011-check';
    const statuses=[{...old,session,instance:'one',directory:'modules/日本語',
        metrics:{'architecture.hexagonal.cli':13}},{...old,session,instance:'two',script:'compile',metrics:{files:123}}];
    const observationSource=()=>({readStatus:async()=>({value:statuses}),readProfile:async()=>({value:[]})});
    const copied=[],copyToClipboard=async text=>{await Promise.resolve();copied.push(text);};
    const run=(args,overrides={})=>runHistory(root,['metrics',...args],{observationSource,copyToClipboard,...overrides});
    for(const args of [[],['--json'],['--script','test'],['--script','test','--json']]){
        const normal=await run(args);assert.equal(normal.code,0,normal.stderr);
        const before=copied.length;
        const clipped=await run([...args,'--clip']);assert.equal(clipped.code,0,clipped.stderr);
        assert.equal(clipped.stdout,normal.stdout);assert.deepEqual(copied.slice(before),[normal.stdout]);
        assert.match(clipped.stdout,/日本語/);
        if(args.includes('--json'))assert.ok(JSON.parse(clipped.stdout).rows.length);
    }
    const normal=await run([]);
    const failed=await run(['--clip'],{copyToClipboard:async()=>{throw Error('clipboard busy');}});
    assert.notEqual(failed.code,0);assert.equal(failed.stdout,normal.stdout);assert.match(failed.stderr,/Copy metrics report to clipboard.*clipboard busy/);
    const unavailable=await run(['--clip'],{copyToClipboard:undefined});
    assert.notEqual(unavailable.code,0);assert.equal(unavailable.stdout,normal.stdout);assert.match(unavailable.stderr,/Clipboard output is unavailable/);
    const before=copied.length;
    const readFailure=await run(['--clip'],{observationSource:()=>({readStatus:async()=>({errors:['bad observations']})})});
    assert.notEqual(readFailure.code,0);assert.equal(readFailure.stdout,'');assert.equal(copied.length,before);
    const invalid=await run(['--session','../bad','--clip']);
    assert.notEqual(invalid.code,0);assert.equal(invalid.stdout,'');assert.equal(copied.length,before);
});
