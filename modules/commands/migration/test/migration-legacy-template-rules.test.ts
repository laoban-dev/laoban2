import {test} from 'node:test';
import assert from 'node:assert/strict';
import {templateParents,templateParent,templateEntries,templateFile} from '../src/migration-legacy-template-rules';
import type {DocumentObject,DocumentValue} from '@laoban/config-discovery';

const path='templates/t/.template.json';
test('header checks accumulate independently and malformed source prefix does not discard valid entries',()=>{
    const bad=templateEntries(path,{files:'wrong',defaultSrcPrefix:null});
    assert.deepEqual(bad.entries,[]);
    assert.deepEqual(bad.diagnostics.map(d=>d.message),['files must be an array or object','defaultSrcPrefix must be a non-empty path']);
    const partial=templateEntries(path,{files:{first:{},second:{file:'x'}},defaultSrcPrefix:42});
    assert.deepEqual(partial.entries,[{item:{},target:'first'},{item:{file:'x'},target:'second'}]);
    assert.deepEqual(partial.diagnostics.map(d=>d.message),['defaultSrcPrefix must be a non-empty path']);
    assert.deepEqual(templateEntries(path,{files:[{file:'x'}]}).entries,[{item:{file:'x'},target:undefined}]);
});
test('parent shorthand, arrays and malformed delete retain inspectable references',()=>{
    assert.deepEqual(templateParents({}),[]);
    assert.deepEqual(templateParents({parent:'base'}),['base']);
    assert.deepEqual(templateParents({parent:[null,'base']}),[null,'base']);
    assert.deepEqual(templateParent(path,{src:'base',delete:['x']}),{reference:'base',diagnostics:[]});
    assert.deepEqual(templateParent(path,{src:'base',delete:[false]}),{reference:'base',diagnostics:[
        {severity:'error',code:'invalid-legacy-template',path,message:'Template parent delete must be an array of filenames'}
    ]});
    assert.deepEqual(templateParent(path,{src:42,delete:42}).diagnostics.map(d=>d.message),['Invalid template parent']);
});
test('array file entries require nonblank file and do not inspect other fields after shape failure',()=>{
    for(const item of [null,{}, {file:['x'],target:null}, {file:' ',target:null}] satisfies DocumentValue[]){
        const evidence=templateFile(path,{}, {item,target:undefined});
        assert.equal(evidence.kind,'skip');
        assert.deepEqual(evidence.diagnostics.map(d=>d.message),['Expected file object with non-empty file']);
    }
});
test('directory declarations validate target and directory in order, never create source requests',()=>{
    const broken=templateFile(path,{}, {item:{target:42,directory:[],postProcess:'secret()'},target:'x'});
    assert.equal(broken.kind,'skip');
    assert.deepEqual(broken.diagnostics.map(d=>d.message),['Expected non-empty target','Invalid directory declaration']);
    const nested=templateFile(path,{}, {item:{directory:{nested:true},postProcess:'secret()'},target:'x'});
    assert.equal(nested.kind,'skip');
    assert.deepEqual(nested.diagnostics.map(d=>d.code),['unsupported-template-directory']);
});
test('map entries select explicit sources before default prefixes and preserve source order and nullish semantics',()=>{
    const doc:DocumentObject={defaultSrcPrefix:'../shared/'};
    const cases:readonly [DocumentValue,boolean,readonly unknown[]][]=[
        [{},false,['../shared/output']],
        [{source:['one','two',null]},true,['one','two',null]],
        [{file:'first',source:'second'},true,['first']],
        [{file:null,source:null},true,['../shared/output']],
        [{file:false},true,[false]]
    ];
    for(const [item,explicit,requested] of cases){
        const file=templateFile(path,doc,{item,target:'output'});
        assert.equal(file.kind,'sources');
        if(file.kind==='sources'){assert.equal(file.explicit,explicit);assert.deepEqual(file.requested,requested);}
    }
});
test('templating and postprocessor findings preserve precedence and redact arguments',()=>{
    const file=templateFile(path,{}, {item:{target:null,templated:{as:'bad'},postProcess:'custom(secret-value)'},target:'x'});
    assert.deepEqual(file.diagnostics.map(d=>d.message),[
        'Expected non-empty target','Legacy templating needs review for x','Legacy post-processor custom needs review for x'
    ]);
    for(const postProcess of ['checkEnv(SECRET)','packageJson()','packageJson(input.json)']){
        const result=templateFile(path,{}, {item:{postProcess},target:'x'});
        assert.equal(result.kind,'sources');
        if(result.kind==='sources')assert.equal(result.postProcessorInput,postProcess==='packageJson(input.json)'?'input.json':undefined);
        assert.deepEqual(result.diagnostics,[]);
    }
});
