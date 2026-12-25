import {createRequire} from 'node:module';
import {test} from 'node:test';
import assert from 'node:assert/strict';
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
