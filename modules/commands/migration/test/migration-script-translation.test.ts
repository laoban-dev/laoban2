import {test} from 'node:test';
import assert from 'node:assert/strict';
import type {DocumentObject,DocumentValue} from '@laoban/config-discovery';
import {translateLegacyScripts} from '../src/migration-script-translation';

const reserved=new Set(['compile','admin']);
const basic:DocumentObject={description:'Custom',commands:['echo ok']};
const translate=(script:DocumentValue)=>translateLegacyScripts({custom:script},'custom',reserved,'yarn');
const reject=(script:DocumentValue,message:string)=>assert.throws(()=>translate(script),{message});
const step=(command:DocumentValue,script:DocumentObject={})=>({...basic,...script,commands:['echo first',command]});
const scriptLabel='Legacy script custom',commandLabel=scriptLabel+' command 2';

test('opt-in selection preserves authored order, ignores unselected definitions, and returns warnings without mutation',()=>{
    const commands=['echo zeta'];
    Object.freeze(commands);
    const zeta=Object.freeze({description:'Zeta',commands,showShell:true});
    const scripts:DocumentObject=Object.freeze({alpha:{...basic,showShell:true},zeta,ignored:null,compile:basic});
    const before=JSON.stringify(scripts);
    assert.deepEqual(translateLegacyScripts(scripts,undefined,reserved,'yarn'),{selected:[],migrated:{},warnings:[]});
    const actual=translateLegacyScripts(scripts,' zeta, alpha ',reserved,'yarn');
    assert.deepEqual(actual,{
        selected:['zeta','alpha'],
        migrated:{zeta:{description:'Zeta',script:[{command:'echo zeta'}]},alpha:{description:'Custom',script:[{command:'echo ok'}]}},
        warnings:['Legacy script zeta: showShell not migrated','Legacy script alpha: showShell not migrated']
    });
    assert.deepEqual(Object.keys(actual.migrated),actual.selected);
    assert.equal(JSON.stringify(scripts),before);
    assert.deepEqual([...reserved],['compile','admin']);
});

test('selection errors retain priority and reject inherited names',()=>{
    for(const selection of ['',',','custom,','custom, custom','missing,missing'])
        assert.throws(()=>translateLegacyScripts({custom:basic},selection,reserved,'yarn'),
            {message:'--scripts requires a comma-separated list of distinct legacy script names'});
    for(const name of ['missing','toString','compile'])
        assert.throws(()=>translateLegacyScripts({custom:basic},name,reserved,'yarn'),{message:'Unknown legacy script: '+name});
    assert.throws(()=>translateLegacyScripts({compile:null},'compile',reserved,'yarn'),
        {message:'Legacy script compile conflicts with a standard V2 command; use the V2 command or migrate manually under another name'});
    assert.throws(()=>translateLegacyScripts({custom:null},'custom,missing',reserved,'yarn'),{message:scriptLabel+': expected object'});
    assert.throws(()=>translateLegacyScripts({custom:null},'missing,custom',reserved,'yarn'),{message:'Unknown legacy script: missing'});
});

test('script translation preserves expressions, legacy manager, file commands and explicit options',()=>{
    const result=translate({
        description:'Legacy scripts',env:{},commandArgs:{},osGuard:'linux',showShell:false,inLinksOrder:true,
        commands:[
            'echo ${packageDetails.name} ${packageDetails.guards.test} ${properties.external} ${packageManager}',
            {command:'shell:echo ${moduleDetails.name}',name:'step',directory:'${properties.path}/${packageManager}',status:false,executionScope:'eachPackage'},
            {command:'js:process.cwd()',executionScope:'oncePerWorkSpace'},
            {command:'file:mkdir(foo)',guard:{value:'${packageDetails.guards.test}',default:false},status:true},
            {command:'echo false',guard:false},
            'file:mkdir'
        ]
    });
    assert.deepEqual(result,{selected:['custom'],warnings:[],migrated:{custom:{
        description:'Legacy scripts',osGuard:'linux',script:[
            {command:'echo ${module.name} ${module.test} ${external} yarn',linksOrder:true},
            {command:'shell:echo ${module.name}',name:'step',directory:'${path}/yarn',status:false,linksOrder:true},
            {command:'file:pwd',scope:'workspace',singleton:true,linksOrder:false},
            {command:'file:mkDir(foo)',guard:{value:'${module.test}',default:false},status:true,linksOrder:true},
            {command:'echo false',guard:false,linksOrder:true},
            {command:'file:mkdir',linksOrder:true}
        ]
    }}});
});

test('script-level guard and explicit false link ordering retain their meaning',()=>{
    const result=translate({...basic,guard:'${packageDetails.guards.test}',inLinksOrder:false,commands:['echo one','echo two']});
    assert.deepEqual(result.migrated.custom,{description:'Custom',script:[
        {command:'echo one',guard:'${module.test}',linksOrder:false},
        {command:'echo two',guard:'${module.test}',linksOrder:false}
    ]});
    const nullCommand=translate({description:'Custom',commands:[{command:'echo ok',guard:null}]});
    assert.deepEqual(nullCommand.migrated.custom,{description:'Custom',script:[{command:'echo ok'}]});
    assert.deepEqual(translate({...basic,guard:false}).migrated.custom,{description:'Custom',script:[{command:'echo ok',guard:false}]});
});

test('script validation preserves exact diagnostic and precedence for independently invalid fields',()=>{
    const cases:readonly [DocumentValue,string][]=[
        [null,': expected object'],[[],': expected object'],
        [{z:1,a:1},': unsupported fields a, z'],
        [{description:'',commands:[],env:null},': expected description and commands'],
        [{...basic,env:null,commandArgs:{x:1}},'.env: expected object'],
        [{...basic,env:{SECRET:'private'},commandArgs:null},': env requires manual migration'],
        [{...basic,commandArgs:[]},'.commandArgs: expected object'],
        [{...basic,commandArgs:{x:1},showShell:null},': commandArgs requires manual migration'],
        [{...basic,showShell:null,inLinksOrder:null,osGuard:null},': showShell must be boolean'],
        [{...basic,showShell:true,inLinksOrder:1,osGuard:null},': inLinksOrder must be boolean'],
        [{...basic,osGuard:' '},': invalid osGuard']
    ];
    cases.forEach(([input,message])=>reject(input,scriptLabel+message));
});

test('command shape validation retains one-based position and original first-error ordering',()=>{
    const cases:readonly [DocumentValue,string][]=[
        [null,': expected object'],[[],': expected object'],
        [{extra:true},': unsupported command fields'],
        [{command:' ',status:null},': expected command'],
        [{command:'echo hi',executionScope:'global',status:null},': unsupported scope'],
        [{command:'js:unsupported()',status:null},': status must be boolean'],
        [{command:'js:unsupported()',executionScope:null},': unsupported scope'],
        [{command:'echo hi',directory:' '},': invalid directory']
    ];
    cases.forEach(([input,message])=>reject(step(input),commandLabel+message));
    reject(step({command:'js:unsupported()',guard:false},{guard:true}),commandLabel+': combined script and command guards require manual migration');
    reject(step({command:'echo ok',guard:null},{guard:false}),commandLabel+': combined script and command guards require manual migration');
});

test('executor checks, template compilation and workspace metadata checks preserve their order',()=>{
    reject(step({command:'js:unknown()',directory:''}),commandLabel+': unsupported legacy executor; migrate manually');
    reject(step({command:'file:mkdir(${laobanDirectory})',directory:''}),
        commandLabel+': project-relative file operation needs manual migration (V2 file operations are working-directory relative)');
    reject(step({command:'echo ${foo|garbage}',directory:''}),'${foo|garbage}: Unknown function: garbage');
    reject(step({command:'echo ${packageDetails.name}',directory:'',executionScope:'oncePerWorkSpace'}),commandLabel+': invalid directory');
    reject(step({command:'echo ${packageDetails.name}',guard:{bad:true},executionScope:'oncePerWorkSpace'}),commandLabel+': workspace command references module metadata');
    reject(step({command:'echo ok',executionScope:'oncePerWorkSpace'},{guard:'${packageDetails.guards.test}'}),commandLabel+': workspace command references module metadata');
    reject(step({command:'echo ok',directory:'${foo|garbage}'}),'${foo|garbage}: Unknown function: garbage');
});

test('guard shape is validated before directory template compilation, without silently coercing null',()=>{
    reject(step({command:'echo ok',guard:{value:'x',extra:true},directory:'${foo|garbage}'}),commandLabel+': unsupported guard');
    reject(step({command:'echo ok',guard:{value:'x',default:null}}),commandLabel+': unsupported guard');
    reject(step({command:'echo ok',guard:{value:false}}),commandLabel+': unsupported guard');
    reject(step({command:'echo ok',guard:[]}),commandLabel+': expected object');
    reject({...basic,guard:null},scriptLabel+' command 1: expected object');
});
