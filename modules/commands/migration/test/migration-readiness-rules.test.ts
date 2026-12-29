import {test} from 'node:test';
import assert from 'node:assert/strict';
import {parseModule} from '@laoban/module-discovery';
import type {ModuleContext} from '@laoban/module-discovery';
import {valueOrThrow} from '@laoban/errors';
import {standardExecutorSyntax} from '@laoban/script-config';
import type {FileUpdate,ModuleUpdate,UpdatePlan,ValidationFinding,ValidationResult} from '@laoban/generation';
import {localFileAccess} from '@laoban/filesystem-local';
import type {StructuredFileFormats} from '@laoban/config-discovery';
import {migrationCounts,migrationPair} from '../src/migration-evidence';
import type {MigrationFile,MigrationModule,MigrationTemplate} from '../src/migration-evidence';
import {readinessFromInventory,readinessFromPlan,readinessFromValidation,readinessFromDevelopment} from '../src/migration-readiness-rules';
import type {ReadinessEvidence,MigrationReadiness} from '../src/migration-readiness-rules';
import {assessMigrationReadiness,proposedManifestRead} from '../src/migration-readiness';

const file=(state:MigrationFile['state']='valid'):MigrationFile=>({path:'descriptor',state});
const both=migrationPair(file(),file()),legacyOnly=migrationPair(file(),file('missing'));
const conflict=migrationPair(file(),file(),true);
const modulePair=(directory:string,pair=both):MigrationModule=>({directory,...pair});
const template=(name:string,state:MigrationTemplate['state']='valid'):MigrationTemplate=>({name,path:name+'/template.yaml',state,sources:[]});
const packageManager:NonNullable<ReadinessEvidence['packageManager']>={declared:'pnpm@12.30.1',manifest:'valid',workspace:'valid',lockfiles:[],rootFiles:{manifest:'managed',workspace:'managed'}};
const emptySummary={project:migrationCounts([both]),version:migrationCounts([both]),modules:migrationCounts([]),templates:{legacy:1,current:1},errors:0,warnings:0};
const ready:ReadinessEvidence={
    root:'/repo',status:'in-progress',summary:emptySummary,project:both,version:both,modules:[modulePair('a'),modulePair('b')],
    templates:{legacy:[template('node')],current:[template('node')],currentComplete:true},packageManager
};
const outcome=(state:MigrationReadiness['state'],reasons:string[]=[],pendingFiles:string[]=[]):MigrationReadiness=>({state,reasons,pendingFiles});

const requirements=[
    'Convert the project configuration.',
    'Convert the legacy version configuration.',
    'Convert all legacy module descriptors.',
    'Convert and resolve all legacy templates.',
    'Register the managed workspace root using admin migration package-manager.'
];

test('initial readiness states have explicit precedence, including conflicts and contradictory evidence',()=>{
    const broken={...ready,project:conflict,version:conflict,modules:[modulePair('a',conflict)],summary:{...emptySummary,errors:2}};
    assert.deepEqual(readinessFromInventory({...broken,status:'new-only'}),outcome('not-applicable'));
    assert.deepEqual(readinessFromInventory({...broken,status:'not-started'}),outcome('blocked',['Resolve migration errors.']));
    assert.deepEqual(readinessFromInventory({...broken,status:'not-started',summary:emptySummary}),outcome('not-started',['Convert the legacy project.']));
    for(const change of [{project:conflict},{version:conflict},{modules:[modulePair('a',conflict)]}]){
        assert.deepEqual(readinessFromInventory({...ready,...change}),outcome('blocked',['Reconcile conflicting legacy and current metadata.']));
    }
    assert.equal(readinessFromInventory({...ready,summary:{...emptySummary,warnings:99}}),undefined);
});

test('independent conversion requirements accumulate in stable order and do not short-circuit',()=>{
    const {packageManager:pm,...withoutManager}=ready;
    assert.deepEqual(readinessFromInventory({...withoutManager,project:legacyOnly,version:legacyOnly,
        modules:[modulePair('a',legacyOnly)],templates:{...ready.templates,currentComplete:false}}),outcome('incomplete',requirements));
    const cases:readonly Partial<ReadinessEvidence>[]=[
        {project:legacyOnly},{version:legacyOnly},{modules:[modulePair('a',legacyOnly)]},
        {templates:{...ready.templates,currentComplete:false}},{packageManager:{...pm!,rootFiles:{manifest:'managed',workspace:'unknown'}}}
    ];
    for(const [i,change] of cases.entries())
        assert.deepEqual(readinessFromInventory({...ready,...change}),outcome('incomplete',[requirements[i]!]));
    assert.equal(readinessFromInventory(ready),undefined);
});

test('template conversion requires valid legacy identities and complete valid current matches, not equal counts',()=>{
    for(const templates of [
        {legacy:[template('node','invalid')],current:[template('node')],currentComplete:true},
        {legacy:[template('node')],current:[template('node','unresolved')],currentComplete:true},
        {legacy:[template('node')],current:[template('other')],currentComplete:true},
        {legacy:[],current:[],currentComplete:false}
    ])assert.deepEqual(readinessFromInventory({...ready,templates}),outcome('incomplete',[requirements[3]!]));
    assert.equal(readinessFromInventory({...ready,templates:{legacy:[template('node')],current:[template('node'),template('extra')],currentComplete:true}}),undefined);
    assert.equal(readinessFromInventory({...ready,templates:{legacy:[],current:[],currentComplete:true}}),undefined);
});

const bytes=new TextEncoder().encode('planned');
const update=(target:string,action:FileUpdate['action']):FileUpdate=>({target,action,bytes,ownership:'managed'});
const moduleUpdate=(directory:string,files:readonly FileUpdate[]=[],templateName:string|undefined='node',name=directory):ModuleUpdate=>
    ({name,directory,files,observations:new Map(),...(templateName===undefined?{}:{template:templateName})});
const clearPlan:UpdatePlan={modules:[moduleUpdate('.'),moduleUpdate('a'),moduleUpdate('b')]};
const passed:ValidationResult={modules:2,findings:[]};

test('plan coverage matches directories, excludes missing templates, and reports omitted modules in inventory order',()=>{
    const e={...ready,modules:[modulePair('b'),modulePair('a'),modulePair('missing',legacyOnly),modulePair('other')]};
    const noTemplate:ModuleUpdate={name:'b',directory:'b',files:[],observations:new Map()};
    const plan:UpdatePlan={modules:[moduleUpdate('a',[],'node','different-name'),noTemplate,moduleUpdate('elsewhere',[],'node','other')]};
    assert.deepEqual(readinessFromPlan(e,plan),outcome('blocked',['Modules excluded from generation or missing a template: b, other']));
    assert.equal(readinessFromPlan(ready,clearPlan),undefined);
});

const finding=(code:string,message:string,module:string):ValidationFinding=>({code,message,module,project:'demo',directory:module,file:'package.json'});
const drift:UpdatePlan={modules:[
    moduleUpdate('b',[update('z','replace'),update('ignore','preserve'),update('same','unchanged')]),
    moduleUpdate('.',[update('pnpm-workspace.yaml','create'),update('init','skip-initialised')]),
    moduleUpdate('a',[update('package.json','create')])
]};

test('validation groups retain raw findings and win over drift and an invalid manager pin',()=>{
    const validation:ValidationResult={modules:3,findings:[finding('build','Missing build','a'),finding('other','Missing build','b'),
        finding('build','Missing build','c'),finding('test','Missing test','a')]};
    const invalid={...ready,packageManager:{...packageManager,declared:'pnpm@latest'}};
    assert.deepEqual(readinessFromValidation(invalid,drift,validation),{
        ...outcome('blocked',['Missing build (2 affected).','Missing build (1 affected).','Missing test (1 affected).',
            'Run laoban admin migration status --full for proposed-manifest details.']),validation
    });
});

test('pending generation sorts root and module paths and precedes the final actual-package-manager check',()=>{
    const invalid={...ready,packageManager:{...packageManager,declared:'pnpm@latest',manifest:'missing' as const}};
    assert.deepEqual(readinessFromValidation(invalid,drift,passed),outcome('incomplete',
        ['Run laoban admin update to generate or refresh planned files.'],['a/package.json','b/z','pnpm-workspace.yaml']));
    const reason=['Review the managed workspace root template; expected an exact pnpm pin and valid root files.'];
    for(const manager of [{...packageManager,declared:'pnpm@latest'},{...packageManager,declared:'npm@1.2.3'},
        {...packageManager,manifest:'invalid' as const},{...packageManager,workspace:'missing' as const}]){
        assert.deepEqual(readinessFromValidation({...ready,packageManager:manager},clearPlan,passed),outcome('blocked',reason));
    }
    const {declared,...withoutPin}=packageManager;
    assert.deepEqual(readinessFromValidation({...ready,packageManager:withoutPin},clearPlan,passed),outcome('blocked',reason));
    const {packageManager:pm,...withoutManager}=ready;
    assert.deepEqual(readinessFromValidation(withoutManager,clearPlan,passed),outcome('blocked',reason));
    for(const pin of [declared,'pnpm@12.30.1-rc.1','pnpm@12.30.1+sha512.abcd'])
        assert.deepEqual(readinessFromValidation({...ready,packageManager:{...pm!,declared:pin!}},clearPlan,passed),undefined);
});

test('inventory decisions and absent verification services do not observe generation targets',async()=>{
    const access={observe:async()=>assert.fail('must not observe')};
    const formats:StructuredFileFormats=new Map();
    assert.deepEqual(await assessMigrationReadiness({...ready,status:'new-only'},localFileAccess,formats,undefined,access),outcome('not-applicable'));
    assert.deepEqual(await assessMigrationReadiness({...ready,version:legacyOnly},localFileAccess,formats,undefined,access),outcome('incomplete',[requirements[1]!]));
    assert.deepEqual(await assessMigrationReadiness(ready,localFileAccess,formats,undefined,access),outcome('incomplete',['Managed file generation has not been verified.']));
});

test('proposed manifest reader respects planner actions and both module name and directory',async()=>{
    const context:ModuleContext={
        module:valueOrThrow(parseModule('a/module.laoban.yaml',{name:'shared',language:'typescript'})),
        project:{name:'demo',description:null,directory:'/repo'},variables:{},properties:{},contributions:[],executorSyntax:standardExecutorSyntax
    };
    const plan:UpdatePlan={modules:[
        moduleUpdate('wrong',[update('preserve','create')],'node','shared'),
        moduleUpdate('a',[update('preserve','create')],'node','wrong'),
        moduleUpdate('a',[update('create','create'),update('replace','replace'),update('unchanged','unchanged'),update('preserve','preserve'),update('skip','skip-initialised')],'node','shared')
    ]};
    const actual=new TextEncoder().encode('actual'),observed:string[]=[];
    const read=proposedManifestRead(plan,{observe:async(directory,target)=>{
        observed.push(directory+'/'+target);
        return target==='directory'?{kind:'directory'}:target==='missing'?{kind:'missing'}:{kind:'file',bytes:actual};
    }});
    for(const target of ['create','replace','unchanged'])assert.equal(await read(context,target),bytes);
    for(const target of ['preserve','skip','unplanned'])assert.equal(await read(context,target),actual);
    assert.equal(await read(context,'missing'),undefined);
    await assert.rejects(read(context,'directory'),/Expected ordinary file: directory/);
    assert.deepEqual(observed,['a/preserve','a/skip','a/unplanned','a/missing','a/directory']);
});

test('development readiness is a final decision with errors before missing configuration',()=>{
    const missing=['.laoban/init.yaml is missing','.laoban/AI_DELIVERY.md is missing'];
    const errors=['.laoban/init.yaml: expected an ordinary file','Invalid task initialisation'];
    assert.deepEqual(readinessFromDevelopment({missing,errors}),outcome('blocked',errors));
    assert.deepEqual(readinessFromDevelopment({missing,errors:[]}),outcome('incomplete',[...missing,
        'Run laoban admin migration development to supply missing development configuration.']));
    assert.deepEqual(readinessFromDevelopment({missing:[],errors:[]}),outcome('ready-for-verification'));
});
