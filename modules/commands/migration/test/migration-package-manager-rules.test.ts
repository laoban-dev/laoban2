import {test} from 'node:test';
import assert from 'node:assert/strict';
import type {DocumentObject,DocumentValue} from '@laoban/config-discovery';
import type {MigrationDiagnostic,MigrationModule,MigrationPair,MigrationTemplate} from '../src/migration-evidence';
import {packageManagerInventoryErrors,packageManagerRootErrors,packageManagerDocument,splitPackageManagerManifest,
    selectWorkspacePatterns,reconcilePackageOverrides} from '../src/migration-package-manager-rules';

const pair=(state:MigrationPair['state']='both',current:MigrationPair['current']['state']='valid'):MigrationPair=>({
    state,legacy:{path:'legacy',state:'valid'},current:{path:'current',state:current}
});
const modulePair=(directory:string,template?:string):MigrationModule=>({
    ...pair(),directory,current:{...pair().current,...(template===undefined?{}:{template})}
});
const diagnostic=(code:string,severity:MigrationDiagnostic['severity']='error'):MigrationDiagnostic=>({code,severity,path:'x',message:'x'});
const validInventory={project:pair(),modules:[modulePair('a')],diagnostics:[]};
const validRoot={project:{},inventory:{modules:validInventory.modules,templates:{current:[],legacy:[],currentComplete:true}}};
const projectError='Convert the project configuration before package manager migration';
const modulesError='Convert all valid module descriptors before package manager migration';
const workspaceError='Invalid V2 workspace; see migration status --full';

test('inventory eligibility composes independent checks in the original first-error order',()=>{
    assert.deepEqual(packageManagerInventoryErrors(validInventory),[]);
    const invalid={project:pair('conflict'),modules:[{directory:'a',...pair('invalid')}],
        diagnostics:[diagnostic('current-workspace-validation'),diagnostic('scan-failed')]};
    assert.deepEqual(packageManagerInventoryErrors(invalid),[projectError,modulesError,workspaceError]);
    for(const project of [pair('both','missing'),pair('invalid'),pair('conflict')])
        assert.deepEqual(packageManagerInventoryErrors({...validInventory,project}),[projectError]);
    for(const mod of [pair('legacy-only','missing'),pair('invalid'),pair('conflict')])
        assert.deepEqual(packageManagerInventoryErrors({...validInventory,modules:[{directory:'a',...mod}]}),[modulesError]);
    for(const code of ['scan-failed','duplicate-legacy-module','duplicate-current-module'])
        assert.deepEqual(packageManagerInventoryErrors({...validInventory,diagnostics:[diagnostic(code)]}),[modulesError]);
    assert.deepEqual(packageManagerInventoryErrors({...validInventory,diagnostics:[diagnostic('current-workspace-validation')]}),[workspaceError]);
    assert.deepEqual(packageManagerInventoryErrors({...validInventory,diagnostics:[diagnostic('scan-failed','warning'),diagnostic('unrelated')]}),[]);
});

test('root registration eligibility retains nullish and catalogue semantics and error priority',()=>{
    const current:MigrationTemplate={name:'node',path:'templates/node',state:'valid',sources:[]};
    const inventory={modules:[modulePair('.','workspace')],templates:{current:[current],legacy:[],currentComplete:true}};
    const errors=[
        'Root template already registered; edit its source files instead of repeating package manager migration',
        'Root template conflicts with a module at the project root',
        'Template name workspace is already used by a module; choose a different root template manually',
        'Package manager migration requires a folder template catalogue; register the root template manually',
        'Existing inherited or unregistered template catalogue requires manual root template registration'
    ];
    assert.deepEqual(packageManagerRootErrors({project:{template:null,templates:{}},inventory}),errors.slice(0,4));
    assert.deepEqual(packageManagerRootErrors({project:{},inventory}),[errors[1],errors[2],errors[4]]);
    assert.deepEqual(packageManagerRootErrors({project:{templates:null},inventory:validRoot.inventory}),[errors[3]]);
    assert.deepEqual(packageManagerRootErrors({project:{},inventory:{...inventory,modules:[]}}),[errors[4]]);
    assert.deepEqual(packageManagerRootErrors({project:{templates:'templates'},inventory:{...inventory,modules:[]}}),[]);
    assert.deepEqual(packageManagerRootErrors(validRoot),[]);
});

test('decoded documents reject unsafe keys at arbitrary depth, and manifest splitting is lossless and pure',()=>{
    for(const invalid of [null,[],42])assert.throws(()=>packageManagerDocument(invalid,'package.json'),{message:'package.json: expected an object'});
    for(const json of ['{"__proto__":{}}','{"nested":[{"constructor":1}]}','{"x":{"prototype":true}}']){
        const input:DocumentValue=JSON.parse(json);
        assert.throws(()=>packageManagerDocument(input,'package.json'),{message:'Unsafe document keys: package.json'});
    }
    const manifest:DocumentObject={name:'demo',packageManager:'yarn@4.0.0',workspaces:['a'],resolutions:{x:'1'},private:true,pnpm:{foo:1}};
    const before=structuredClone(manifest);
    assert.deepEqual(packageManagerDocument(manifest,'package.json'),manifest);
    assert.deepEqual(splitPackageManagerManifest(manifest),{packageManager:'yarn@4.0.0',workspaces:['a'],resolutions:{x:'1'},rest:{name:'demo',private:true,pnpm:{foo:1}}});
    assert.deepEqual(manifest,before);
    for(const packageManager of [null,1,{}])assert.throws(()=>splitPackageManagerManifest({packageManager}),{message:'Invalid packageManager in package.json'});
    assert.deepEqual(splitPackageManagerManifest({name:'demo'}),{packageManager:undefined,workspaces:undefined,resolutions:undefined,rest:{name:'demo'}});
});

const retained='Workspace patterns retained; verify pnpm includes all intended modules and excludes generated artifacts.';
const derived='Workspace packages derived from converted module directories; add any unmanaged packages explicitly.';
test('workspace pattern selection preserves authored order, exact matches, empty lists and sorted fallback',()=>{
    const modules=[{directory:'z'},{directory:'.'},{directory:'a/b'}];
    const patterns=['z/**','!z/ignore/**','a/*','a/*'];
    assert.deepEqual(selectWorkspacePatterns(patterns,undefined,modules),{patterns,warning:retained});
    assert.deepEqual(selectWorkspacePatterns({packages:patterns},patterns,modules),{patterns,warning:retained});
    assert.deepEqual(selectWorkspacePatterns(undefined,patterns,modules),{patterns,warning:retained});
    assert.deepEqual(selectWorkspacePatterns([],[],modules),{patterns:[],warning:retained});
    assert.deepEqual(selectWorkspacePatterns(undefined,undefined,modules),{patterns:['a/b','z'],warning:derived});
    assert.deepEqual(selectWorkspacePatterns(undefined,undefined,[]),{patterns:[],warning:derived});
    assert.throws(()=>selectWorkspacePatterns(['a','b'],['b','a'],modules),{message:'Existing pnpm workspace packages differ from legacy workspaces; reconcile manually'});
    assert.deepEqual(modules,[{directory:'z'},{directory:'.'},{directory:'a/b'}]);
});

test('workspace pattern validation preserves the legacy-first order and does not validate unused fallback modules',()=>{
    const invalidModules=[{directory:'../escape'}];
    assert.deepEqual(selectWorkspacePatterns(['modules/*'],undefined,invalidModules),{patterns:['modules/*'],warning:retained});
    for(const p of ['', ' a','a ','../a','/a','!/a','a//b','a/../b','C:/a','a\\b','a\n','!','a/']){
        assert.throws(()=>selectWorkspacePatterns([p],['a'],[]),{message:'workspaces: expected portable relative workspace patterns'});
        assert.throws(()=>selectWorkspacePatterns(undefined,[p],[]),{message:'pnpm-workspace.yaml packages: expected portable relative workspace patterns'});
    }
    assert.throws(()=>selectWorkspacePatterns({packages:[],nohoist:[]},['a'],[]),{message:'Unsupported Yarn workspaces settings; migrate manually'});
    assert.throws(()=>selectWorkspacePatterns({packages:null},false,[]),{message:'workspaces.packages: expected portable relative workspace patterns'});
    assert.throws(()=>selectWorkspacePatterns(null,false,[]),{message:'workspaces: expected an object'});
    assert.throws(()=>selectWorkspacePatterns(undefined,undefined,invalidModules),{message:'module directories: expected portable relative workspace patterns'});
});

const otherSettings='Other package.json pnpm settings retained; review compatibility with the selected pnpm version.';
test('override reconciliation normalises supported selectors, keeps source order, and preserves unrelated original pnpm policy',()=>{
    const rest:DocumentObject={name:'demo',pnpm:{overrides:{'foo@^1':'2',bar:'3'},onlyBuiltDependencies:['custom']}};
    const resolutions:DocumentObject={'foo@npm:^1':'2','foo@^1':'2','@scope/pkg@npm:*':'4','unqualified':'5'};
    const workspace:DocumentObject={overrides:{baz:'6','foo@^1':'2'},allowBuilds:{custom:false}};
    const before=structuredClone({rest,resolutions,workspace});
    const actual=reconcilePackageOverrides(rest,resolutions,workspace);
    assert.deepEqual(actual,{
        rest:{name:'demo',pnpm:{onlyBuiltDependencies:['custom']}},
        pnpm:rest.pnpm,overrides:{baz:'6','foo@^1':'2',bar:'3','@scope/pkg@*':'4',unqualified:'5'},warnings:[otherSettings]
    });
    assert.deepEqual(Object.keys(actual.overrides),['baz','foo@^1','bar','@scope/pkg@*','unqualified']);
    assert.deepEqual({rest,resolutions,workspace},before);
    assert.deepEqual(reconcilePackageOverrides({name:'demo',pnpm:{overrides:{x:'1'}}},undefined,{}),{
        rest:{name:'demo'},pnpm:{overrides:{x:'1'}},overrides:{x:'1'},warnings:[]
    });
    assert.deepEqual(reconcilePackageOverrides({pnpm:{}},undefined,{}),{rest:{pnpm:{}},pnpm:{},overrides:{},warnings:[otherSettings]});
    assert.deepEqual(reconcilePackageOverrides({},undefined,{}),{rest:{},pnpm:{},overrides:{},warnings:[]});
});

test('override validation preserves selector, dictionary and conflict precedence without broadening constraints',()=>{
    for(const selector of ['a/b','**/foo','foo@file:abc','foo@latest','foo@git:abc']){
        assert.throws(()=>reconcilePackageOverrides({pnpm:null},{foo:null,[selector]:'1'},{overrides:null}),
            {message:'Unsupported Yarn resolution selector: '+selector});
    }
    assert.throws(()=>reconcilePackageOverrides({pnpm:null},{foo:4},{}),{message:'Expected a non-empty override for foo'});
    assert.throws(()=>reconcilePackageOverrides({pnpm:null},null,{}),{message:'resolutions: expected an object'});
    assert.throws(()=>reconcilePackageOverrides({pnpm:null},undefined,{overrides:null}),{message:'package.json pnpm: expected an object'});
    assert.throws(()=>reconcilePackageOverrides({pnpm:{overrides:null}},undefined,{overrides:null}),{message:'workspace overrides: expected an object'});
    assert.throws(()=>reconcilePackageOverrides({pnpm:{overrides:null}},undefined,{overrides:{bad:42}}),{message:'package.json pnpm.overrides: expected an object'});
    for(const value of [null,42,'','   '])assert.throws(()=>reconcilePackageOverrides({},undefined,{overrides:{bad:value}}),{message:'Expected a non-empty override for bad'});
    assert.throws(()=>reconcilePackageOverrides({}, {'x@npm:^1':'2','x@^1':'3'},{}),{message:'Conflicting dependency override: x@^1'});
    assert.throws(()=>reconcilePackageOverrides({pnpm:{overrides:{x:'2'}}},{y:'3'},{overrides:{x:'1'}}),{message:'Conflicting dependency override: x'});
    assert.throws(()=>reconcilePackageOverrides({}, {x:'2'},{overrides:{x:'1'}}),{message:'Conflicting dependency override: x'});
});
