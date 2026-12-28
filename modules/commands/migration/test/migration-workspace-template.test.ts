import {test} from 'node:test';
import assert from 'node:assert/strict';
import {rootWorkspaceDocuments} from '../src/migration-workspace-template';

type Input=Parameters<typeof rootWorkspaceDocuments>[0];
const input:Input={
    files:{manifest:'package.json',workspace:'pnpm-workspace.yaml'},
    manifestFields:{name:'root-name',version:'0.0.0',scripts:{literal:'echo ${HOME}',version:'echo ${version}'},
        dependencies:{lib:'workspace:*'},custom:{list:[null,1],tag:'literal'}},
    workspaceFields:{tag:'old-tag',packages:['old'],overrides:{old:'1'},allowBuilds:{esbuild:false},blockExoticSubdeps:false},
    project:{name:'different-project-name',templates:'old-catalogue',properties:{keep:true},version:'unrelated'},
    catalogue:'custom/catalogue',manager:'pnpm@11.25.0',patterns:['z','!z/ignored','a'],overrides:{foo:'2'},
    version:'2.3.4',preserveWorkspaceFormatting:false
};
const literalWarning='No V2 version configuration; root version and tag are retained as literal values. Add version/releaseTag injections if versioning is introduced.';
const versionedTemplate={language:'workspace',files:[
    {file:'package.json',parse:'json',inject:[{from:'version',to:'version'}]},
    {file:'pnpm-workspace.yaml',parse:'yaml',inject:[{from:'releaseTag',to:'tag'}]}
]};

test('versioned documents retain all unrelated fields, omit only dynamic source fields and register the correct root template',()=>{
    const before=structuredClone(input);
    const result=rootWorkspaceDocuments(input);
    const {version:_,...manifestFields}=input.manifestFields,{tag:__,...workspaceFields}=input.workspaceFields;
    assert.deepEqual(result,{
        nextManifest:{...input.manifestFields,packageManager:input.manager,version:'2.3.4'},
        nextWorkspace:{...input.workspaceFields,packages:input.patterns,overrides:input.overrides,tag:'latest'},
        sourceManifest:{...manifestFields,packageManager:input.manager},
        sourceWorkspace:{...workspaceFields,packages:input.patterns,overrides:input.overrides},
        rootTemplate:versionedTemplate,
        nextProject:{...input.project,templates:'custom/catalogue',template:'workspace'},
        warnings:[]
    });
    assert.deepEqual(input,before);
    assert.notEqual(result.nextManifest,result.sourceManifest);
    assert.notEqual(result.nextWorkspace,result.sourceWorkspace);
    assert.deepEqual(Object.keys(result.sourceManifest),['name','scripts','dependencies','custom','packageManager']);
    assert.deepEqual(Object.keys(result.sourceWorkspace),['packages','overrides','allowBuilds','blockExoticSubdeps']);
});

test('stable and each prerelease stage use the existing releaseTag policy without changing literal scripts',()=>{
    for(const [version,tag] of [
        ['2.3.4','latest'],['2.3.4-alpha.1','next'],['2.3.4-beta.2','next'],['2.3.4-rc.3','next']
    ]){
        const result=rootWorkspaceDocuments({...input,version});
        assert.equal(result.nextManifest.version,version);
        assert.equal(result.nextWorkspace.tag,tag);
        assert.equal(Object.hasOwn(result.sourceManifest,'version'),false);
        assert.equal(Object.hasOwn(result.sourceWorkspace,'tag'),false);
        assert.deepEqual(result.sourceManifest.scripts,input.manifestFields.scripts);
        assert.deepEqual(result.rootTemplate,versionedTemplate);
        assert.deepEqual(result.warnings,[]);
    }
});

test('versioned annotated YAML requests formatting preservation only for the workspace source',()=>{
    const result=rootWorkspaceDocuments({...input,preserveWorkspaceFormatting:true});
    assert.deepEqual(result.rootTemplate,{language:'workspace',files:[
        {file:'package.json',parse:'json',inject:[{from:'version',to:'version'}]},
        {file:'pnpm-workspace.yaml',parse:'yaml',preserveFormatting:true,inject:[{from:'releaseTag',to:'tag'}]}
    ]});
    const normal=rootWorkspaceDocuments(input);
    assert.deepEqual(result.nextManifest,normal.nextManifest);
    assert.deepEqual(result.nextWorkspace,normal.nextWorkspace);
    assert.deepEqual(result.sourceWorkspace,normal.sourceWorkspace);
});

test('unversioned roots copy literal metadata and preserve even explicit null values without injecting anything',()=>{
    for(const preserveWorkspaceFormatting of [false,true]){
        const result=rootWorkspaceDocuments({...input,version:undefined,preserveWorkspaceFormatting,
            manifestFields:{...input.manifestFields,version:null},workspaceFields:{...input.workspaceFields,tag:null}});
        const expectedManifest={...input.manifestFields,version:null,packageManager:input.manager};
        const expectedWorkspace={...input.workspaceFields,tag:null,packages:input.patterns,overrides:input.overrides};
        assert.deepEqual(result.nextManifest,expectedManifest);
        assert.deepEqual(result.sourceManifest,expectedManifest);
        assert.deepEqual(result.nextWorkspace,expectedWorkspace);
        assert.deepEqual(result.sourceWorkspace,expectedWorkspace);
        assert.deepEqual(result.rootTemplate,{language:'workspace',files:['package.json','pnpm-workspace.yaml']});
        assert.deepEqual(result.warnings,[literalWarning]);
        assert.notEqual(result.sourceManifest,result.nextManifest);
        assert.notEqual(result.sourceWorkspace,result.nextWorkspace);
    }
});

test('missing version/tag remain absent for literal sources; empty overrides do not synthesise or delete authored settings',()=>{
    const bare={...input,version:undefined,manifestFields:{name:'demo'},workspaceFields:{allowBuilds:{custom:false}},patterns:[],overrides:{}};
    const result=rootWorkspaceDocuments(bare);
    assert.deepEqual(result.nextManifest,{name:'demo',packageManager:input.manager});
    assert.deepEqual(result.nextWorkspace,{allowBuilds:{custom:false},packages:[]});
    assert.deepEqual(result.sourceManifest,result.nextManifest);
    assert.deepEqual(result.sourceWorkspace,result.nextWorkspace);
    assert.deepEqual(result.warnings,[literalWarning]);
    for(const version of [undefined,'2.3.4']){
        const existing=rootWorkspaceDocuments({...bare,version,workspaceFields:{overrides:{manual:'1'}}});
        assert.deepEqual(existing.sourceWorkspace,{overrides:{manual:'1'},packages:[]});
    }
});

test('versioned source construction handles absent fields and adding overrides without changing unrelated policy',()=>{
    const result=rootWorkspaceDocuments({...input,manifestFields:{name:'root'},workspaceFields:{customPolicy:{tag:'keep'}},
        overrides:{'@scope/pkg@^1':'2'},patterns:['modules/*']});
    assert.deepEqual(result.sourceManifest,{name:'root',packageManager:input.manager});
    assert.deepEqual(result.nextManifest,{name:'root',packageManager:input.manager,version:'2.3.4'});
    assert.deepEqual(result.sourceWorkspace,{customPolicy:{tag:'keep'},packages:['modules/*'],overrides:{'@scope/pkg@^1':'2'}});
    assert.deepEqual(result.nextWorkspace,{...result.sourceWorkspace,tag:'latest'});
});
