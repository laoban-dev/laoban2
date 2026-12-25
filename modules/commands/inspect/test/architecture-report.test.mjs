import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
const {architectureGrouping,renderArchitectureReport}=require('../src/architecture-report');

const modules=[
    {name:'one',component:'execution',directory:'different/location'},
    {name:'two',component:'configuration',directory:'other'},
    {name:'three',component:null,directory:'unassigned'}
];
const external=(module,file,line,message)=>({policy:'hexagonal',code:'external-import',module,file,line,message});
const report={
    policies:['components','hexagonal','no-classes'],moduleCount:4,
    violations:[
        external('one','different/location/src/a.ts',12,'imports node:fs'),
        {policy:'components',code:'module-cycle',message:'one, two'},
        {policy:'no-classes',code:'class',module:'two',file:'other/src/b.ts',line:5,message:'Parser is a class'},
        external('one','different/location/src/a.ts',2,'imports node:path'),
        external('three','unassigned/src/c.ts',1,'imports node:os'),
        external('one','different/location/src/z.ts',1,'imports node:os')
    ],
    exceptions:[{policy:'no-classes',file:'other/src/b.ts',name:'Allowed',why:'Required by API'}]
};

test('component-first report uses declared membership, groups module ownership and preserves every finding',()=>{
    const snapshot=structuredClone(report);
    const output=renderArchitectureReport(report,modules);
    assert.equal(output,[
        'Architecture: 6 violations across 4 checked modules (3 affected)',
        '',
        'Component: execution (3 violations)',
        '  Module: one [different/location] (3 violations)',
        '    src/a.ts:2: [hexagonal/external-import] imports node:path',
        '    src/a.ts:12: [hexagonal/external-import] imports node:fs',
        '    src/z.ts:1: [hexagonal/external-import] imports node:os',
        '',
        'Component: configuration (1 violation)',
        '  Module: two [other] (1 violation)',
        '    src/b.ts:5: [no-classes/class] Parser is a class',
        '',
        'Unassigned modules (1 violation)',
        '  Module: three [unassigned] (1 violation)',
        '    src/c.ts:1: [hexagonal/external-import] imports node:os',
        '',
        'Workspace-level findings (1 violation)',
        '  [components/module-cycle] one, two',
        '',
        'Approved exceptions (1)',
        '  [no-classes] other/src/b.ts Allowed: Required by API',
        ''
    ].join('\n'));
    assert.deepEqual(report,snapshot);
});

test('defect groups include their policy, then modules; module grouping has no component wrapper',()=>{
    const defect=renderArchitectureReport(report,modules,'defect');
    assert.match(defect,/Defect: hexagonal\/external-import \(4 violations\)\n  Module: one \[execution \| different\/location\] \(3 violations\)/);
    assert.match(defect,/src\/a.ts:2: imports node:path/);
    assert.match(defect,/Defect: components\/module-cycle \(1 violation\)\n  Workspace-level findings \(1 violation\)\n    one, two/);
    assert.match(defect,/Defect: no-classes\/class \(1 violation\)/);
    assert.doesNotMatch(defect,/\[hexagonal\/external-import\]/);
    const byModule=renderArchitectureReport(report,modules,'module');
    assert.match(byModule,/\nModule: one \[execution \| different\/location\] \(3 violations\)\n  src\/a.ts:2:/);
    assert.match(byModule,/\nModule: three \[\(unassigned\) \| unassigned\]/);
    assert.doesNotMatch(byModule,/Component: execution/);
    assert.match(byModule,/Workspace-level findings \(1 violation\)\n  \[components\/module-cycle\] one, two/);
});

const cells=output=>output.trim().split('\n').map(line=>line.trim().split(/\s{2,}/));
test('component summary pivots observed defects into counts, keeps zero cells and reconciles the totals',()=>{
    const summary=renderArchitectureReport(report,modules,'component',true);
    assert.deepEqual(cells(summary).slice(1,7),[
        ['COMPONENT','module-cycle','external-import','class','TOTAL'],
        ['execution','0','3','0','3'],
        ['configuration','0','0','1','1'],
        ['Unassigned modules','0','1','0','1'],
        ['Workspace-level findings','1','0','0','1'],
        ['TOTAL','1','4','1','6']
    ]);
    assert.match(summary,/Approved exceptions \(1\)/);
    assert.doesNotMatch(summary,/src\/a\.ts|Required by API/);
    assert.match(renderArchitectureReport(report,modules,'defect',true),/Defect: hexagonal\/external-import \(4 violations\)/);
    assert.doesNotMatch(renderArchitectureReport(report,modules,'defect',true),/Module: one|src\/a\.ts/);
});

test('module summary uses the same columns and does not depend on source directory names',()=>{
    const summary=renderArchitectureReport(report,modules,'module',true);
    assert.deepEqual(cells(summary).slice(1,7),[
        ['MODULE','module-cycle','external-import','class','TOTAL'],
        ['one','0','3','0','3'],
        ['three','0','1','0','1'],
        ['two','0','0','1','1'],
        ['Workspace-level findings','1','0','0','1'],
        ['TOTAL','1','4','1','6']
    ]);
    assert.doesNotMatch(summary,/different\/location/);
});

test('new defect codes appear automatically and duplicate codes are qualified by policy',()=>{
    const overlap={
        ...report,exceptions:[],violations:[
            {policy:'components',code:'unknown-module',module:'one',message:'a'},
            {policy:'hexagonal',code:'unknown-module',module:'one',message:'b'},
            {policy:'hexagonal',code:'new-defect',module:'two',message:'c'}
        ]
    };
    assert.deepEqual(cells(renderArchitectureReport(overlap,modules,'component',true)).slice(1),[
        ['COMPONENT','components/unknown-module','new-defect','hexagonal/unknown-module','TOTAL'],
        ['execution','1','0','1','2'],
        ['configuration','0','1','0','1'],
        ['TOTAL','1','1','1','3']
    ]);
});

test('disabled, passing and missing attribution reports are not misleading',()=>{
    assert.equal(renderArchitectureReport({...report,policies:[],violations:[],exceptions:[]},modules),'Architecture checks disabled\n');
    assert.equal(renderArchitectureReport({...report,violations:[],exceptions:[]},modules),'Architecture: 0 violations across 4 checked modules (0 affected)\n');
    assert.equal(renderArchitectureReport({...report,violations:[],exceptions:[]},modules,'component',true),'Architecture: 0 violations across 4 checked modules (0 affected)\n');
    const orphan={...report,violations:[external('unknown','other/src/u.ts',3,'imports node:fs')],exceptions:[]};
    assert.match(renderArchitectureReport(orphan,modules),/Unknown component \(1 violation\)\n  Module: unknown \(1 violation\)\n    other\/src\/u.ts:3:/);
});

test('only valid text grouping combinations are accepted',()=>{
    assert.deepEqual(architectureGrouping({}),{value:'component'});
    for(const by of ['component','module','defect'])assert.deepEqual(architectureGrouping({by}),{value:by});
    assert.match(architectureGrouping({by:'invalid'}).errors[0],/Expected component, module, defect/);
    assert.match(architectureGrouping({json:true,by:'defect'}).errors[0],/text report options/);
    assert.match(architectureGrouping({json:true,summary:true}).errors[0],/text report options/);
    assert.deepEqual(architectureGrouping({json:true}),{value:'component'});
});
