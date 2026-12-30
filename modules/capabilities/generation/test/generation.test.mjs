import * as nodePaths from 'node:path';
const testPaths={...nodePaths,windowsIsAbsolute:nodePaths.win32.isAbsolute};
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {resolve,join} from 'node:path';
const require=createRequire(import.meta.url);
const testFormats=require('@laoban/config-discovery').standardFileFormats(require('@laoban/yaml-format').yamlFileFormat);
const {valueOrThrow:ok,value,errors}=require('@laoban/errors');
const {parseTemplate,resolveTemplates}=require('@laoban/template-config');
const {decodeDocument}=require('@laoban/config-discovery');
const {generateModule,combineLayers,acquireGenerationSources}=require('../src/index');
const fail=(r,p)=>assert.match(r.errors?.join('\n')??'',p);
const mark=s=>'$'+'{'+s+'}';
const base=resolve('generation');
const def=(name,details)=>ok(parseTemplate(testPaths,name,join(base,name,'template.yaml'),details,testFormats));
const effective=(...ds)=>ok(resolveTemplates(new Map(ds.map(d=>[d.name,d])))).effective.get(ds.at(-1).name);
const context=(authored={},variables={})=>({module:{name:'@scope/demo',language:'typescript',description:'a "quote" \\ slash',authored,resolved:authored,dependencies:{links:new Set(['@scope/a','@scope/b']),devLinks:new Set(['@scope/dev']),peerLinks:new Set(['@scope/peer'])}},variables:{moduleName:'@scope/demo',text:'hello',...variables}});
const bytes=v=>typeof v==='string'?Buffer.from(v):v;
const sources=(pairs)=>new Map(pairs.map(([where,filename,v])=>[join(base,where,filename),bytes(v)]));
const json=f=>JSON.parse(Buffer.from(f.bytes).toString());
test('byte copy, text, JSON, YAML, dependencies, generic injection, ordered layers and init plan',()=>{
    const a=def('base',{language:'typescript',files:[
        'binary.dat',{file:'p.json',target:'package.json',parse:'json',template:'dollarsBrace',inject:[{from:'feature',to:'config.feature'}]},
        {file:'settings.yaml',parse:'yaml',inject:[{from:'moduleDetails.extra',to:'nested.more'}]},
        {file:'greeting',target:'src/'+mark('moduleName|lastSegment')+'.txt',template:'dollarsBrace'}],
        initialise:{whenMissing:'src/index.ts',files:[{file:'starter',target:'src/index.ts',template:'dollarsBrace'}]}});
    const b=def('child',{parent:'base',files:[{file:'more.json',target:'package.json',parse:'json'},'binary.dat']});
    const template=effective(a,b);
    const c=context({extra:[false,0],contributions:{'package.json':{scripts:{test:'local'},arr:[3],dependencies:{external:'^1'}}}},{feature:{enabled:true}});
    const src=sources([['base','binary.dat',Buffer.from([255,0])],['child','binary.dat',Buffer.from([254,1,0])],
        ['base','p.json','{"description":'+mark('moduleDetails.description|default("override")|json')+',"scripts":{"compile":"tsc","test":"base"},"arr":[1]}'],
        ['child','more.json','{"scripts":{"test":"child"},"arr":[2]}'],['base','settings.yaml','nested: {a: 2}'],
        ['base','greeting',mark('text')],['base','starter','export const name = '+mark('moduleName|json')]]);
    const before=JSON.stringify(c);
    const plan=ok(generateModule(c,template,src,{formats:testFormats}));
    assert.deepEqual(plan.files.map(f=>f.target),['binary.dat','package.json','settings.yaml','src/demo.txt']);
    assert.deepEqual([...plan.files[0].bytes],[254,1,0]);
    assert.deepEqual(json(plan.files[1]),{name:'@scope/demo',description:'override',dependencies:{'@scope/a':'workspace:*','@scope/b':'workspace:*',external:'^1'},devDependencies:{'@scope/dev':'workspace:*'},peerDependencies:{'@scope/peer':'workspace:*'},scripts:{compile:'tsc',test:'local'},arr:[1,2,3],config:{feature:{enabled:true}}});
    assert.deepEqual(ok(decodeDocument(testPaths,'x.yaml',plan.files[2].bytes,testFormats)),{nested:{a:2,more:[false,0]}});
    assert.equal(Buffer.from(plan.files[3].bytes).toString(),'hello');
    assert.equal(plan.initialise[0].whenMissing,'src/index.ts');
    assert.equal(plan.initialise[0].files[0].ownership,'create-if-missing');
    assert.equal(Buffer.from(plan.initialise[0].files[0].bytes).toString(),'export const name = "@scope/demo"');
    assert.equal(JSON.stringify(c),before);
    plan.files[0].bytes[0]=0;
    assert.equal(src.get(join(base,'child','binary.dat'))[0],254);
    assert.equal(ok(generateModule(c,template,src,{formats:testFormats})).files[0].bytes[0],254);
});
test('merge identities, ordered fold composition over shape-compatible records, explicit non-associativity on type changes',()=>{
    const cases=[{}, {x:{a:1},arr:[1]}, {x:{b:false},arr:[2]}, {x:{a:0},arr:[]}, {other:'x'}];
    for(const a of cases){
        assert.deepEqual(combineLayers([{},a]),a);assert.deepEqual(combineLayers([a,{}]),a);
        for(const b of cases)for(const c of cases){
            assert.deepEqual(combineLayers([a,b,c]),combineLayers([combineLayers([a,b]),c]));
            assert.deepEqual(combineLayers([a,b,c]),combineLayers([a,combineLayers([b,c])]));
        }
    }
    const [a,b,c]=[{x:{a:1}},{x:2},{x:{b:1}}];
    assert.notDeepEqual(combineLayers([a,b,c]),combineLayers([a,combineLayers([b,c])]));
});
test('all failure paths are atomic and target collisions are portable',()=>{
    const run=(files,src,ctx=context(),initialise)=>generateModule(ctx,effective(def('a',{language:'typescript',files,...(initialise?{initialise}:{})})),sources(src),{formats:testFormats});
    fail(run(['missing'],[]),/Missing source/);
    fail(run([{file:'x',template:'dollarsBrace'}],[['a','x',Buffer.from([255])]]),/Decode template/);
    fail(run([{file:'x',parse:'json'}],[['a','x','broken']]),/decode document/);
    fail(run([{file:'x',parse:'json'}],[['a','x','[]']]),/structured object/);
    fail(run([{file:'x',parse:'json'}],[['a','x','{"x":{"__proto__":1}}']]),/safe keys/);
    fail(run([{file:'x',parse:'json',inject:[{from:'missing',to:''}]}],[['a','x','{}']]),/Missing injection source/);
    fail(run([{file:'x',parse:'json',inject:[{from:'text',to:''}]}],[['a','x','{}']]),/structured object/);
    fail(run([{file:'x',target:mark('target')}],[['a','x','x']],context({}, {target:'../escape'})),/Unsafe/);
    fail(run([{file:'x',target:'foo'},{file:'x',target:'FOO'}],[['a','x','x']]),/Conflicting generation targets/);
    fail(run([{file:'x',target:'foo'},{file:'x',target:'FOO/bar'}],[['a','x','x']]),/File\/parent/);
    fail(run([{file:'x',parse:'json'},{file:'x',parse:'yaml'}],[['a','x','{}']]),/Conflicting parse/);
    fail(run([{file:'x'},{file:'x',ownership:'create-if-missing'}],[['a','x','x']]),/Conflicting ownership/);
    fail(run(['x'],[['a','x','x']],context({contributions:{nope:{}}})),/no declared target/);
    fail(run(['x'],[['a','x','x']],context({contributions:{x:{}}})),/structured target/);
    fail(run(['x'],[['a','x','x']],context(),{whenMissing:'s',files:['x']}),/Conflicting generation targets/);
});
test('language contributor is open for extension and warnings survive success and failure',()=>{
    const template=effective(def('a',{language:'other',files:[{file:'x',parse:'json',inject:[{from:'languageContributions.data',to:'injected'}]}]}));
    const ctx=context();ctx.module.language='other';
    const languages=new Map([['other',()=>({...value({variables:{data:false},files:new Map([['x',{base:1}]])}),warnings:['custom warning']})]]);
    const r=generateModule(ctx,template,sources([['a','x','{"other":2}']]),{formats:testFormats,languages});
    assert.deepEqual(json(ok(r).files[0]),{base:1,other:2,injected:false});
    assert.deepEqual(r.warnings,['custom warning']);
    assert.deepEqual(generateModule(ctx,template,new Map(),{formats:testFormats,languages}).warnings,['custom warning']);
});
test('source acquisition deduplicates, never writes, refuses a linked segment',async()=>{
    const template=effective(def('a',{files:[{file:'dir/x',target:'a'},{file:'dir/x',target:'b'}]}));
    const reads=[];
    const files={paths:testPaths,inspect:async p=>p.endsWith(join('dir','x'))?'file':'directory',readBytes:async p=>{reads.push(p);return Buffer.from('hi');}};
    const acquired=ok(await acquireGenerationSources(files,template));
    assert.equal(acquired.size,1);assert.equal(reads.length,1);
    fail(await acquireGenerationSources({...files,inspect:async()=> 'symlink'},template),/non-linked/);
});
test('non-associative shape changes use the exact language/file/injection/module left fold',()=>{
    const template=effective(def('a',{language:'custom',files:[{file:'x',parse:'json',inject:[{from:'feature',to:'entry'}]}]}));
    const ctx=context({}, {feature:{b:1}});ctx.module.language='custom';
    const languages=new Map([['custom',()=>value({variables:{},files:new Map([['x',{entry:{a:1}}]])})]]);
    const result=ok(generateModule(ctx,template,sources([['a','x','{"entry":2}']]),{formats:testFormats,languages}));
    assert.deepEqual(json(result.files[0]),{entry:{b:1}});
});

test('registered third codec participates in template layers, injections and initialisation without special dispatch',()=>{
    const {standardFileFormats}=require('@laoban/config-discovery');
    const calls=[];
    const codec={
        parse:(source,bytes)=>{calls.push(source);return value(JSON.parse(Buffer.from(bytes).toString().slice(1)));},
        serialise:doc=>value(Buffer.from('!'+JSON.stringify(doc)))
    };
    const formats=new Map([...standardFileFormats(require('@laoban/yaml-format').yamlFileFormat),['custom',codec]]);
    const parse=(name,document)=>ok(parseTemplate(testPaths,name,join(base,name,'template.yaml'),document,formats));
    const a=parse('a',{language:'typescript',files:[{file:'a',target:'settings',parse:'custom',inject:[{from:'text',to:'injected'}]}]});
    const b=parse('b',{parent:'a',files:[{file:'b',target:'settings',parse:'custom'}],initialise:{whenMissing:'start',files:[{file:'start',parse:'custom'}]}});
    const src=sources([['a','a','!{"items":[1]}'],['b','b','!{"items":[2]}'],['b','start','!{"start":true}']]);
    const ctx=context({contributions:{settings:{items:[3]}}});
    const plan=ok(generateModule(ctx,effective(a,b),src,{formats}));
    assert.equal(Buffer.from(plan.files[0].bytes).toString(),'!{"items":[1,2,3],"injected":"hello"}');
    assert.equal(Buffer.from(plan.initialise[0].files[0].bytes).toString(),'!{"start":true}');
    assert.deepEqual(calls,[join(base,'a','a'),join(base,'b','b'),join(base,'b','start')]);
    fail(generateModule(ctx,effective(a,b),src,{formats:testFormats}),/Unknown structured file format: custom/);
    fail(generateModule(ctx,effective(a,b),src,{formats:new Map([['custom',{...codec,parse:()=>errors('parse failed')} ]])}),/parse failed/);
    fail(generateModule(ctx,effective(a,b),src,{formats:new Map([['custom',{...codec,serialise:()=>errors('serialise failed')} ]])}),/serialise failed/);
    fail(generateModule(ctx,effective(a,b),src,{formats:new Map([['custom',{...codec,parse:()=>value([])} ]])}),/structured object/);
    fail(parseTemplate(testPaths,'a','a.yaml',{files:[{file:'a',parse:'custom'}]},testFormats),/Invalid/);
    fail(parseTemplate(testPaths,'a','a.yaml',{files:[{file:'a',parse:'json'}]},new Map([['custom',codec]])),/Invalid/);
});

test('opt-in scoped structured edits preserve comments while retaining exact merge semantics',()=>{
    const spec={file:'settings.yaml',parse:'yaml',preserveFormatting:true,inject:[{from:'tag',to:'tag'}]};
    const file='# rationale\nkeep: "literal" # inline\ntag: old\n';
    const src=sources([['a','settings.yaml',file]]);
    const ctx=context({}, {tag:'next'});
    const plan=ok(generateModule(ctx,effective(def('a',{language:'typescript',files:[spec]})),src,{formats:testFormats}));
    const result=Buffer.from(plan.files[0].bytes).toString();
    assert.match(result,/# rationale/);
    assert.match(result,/keep: "literal" # inline/);
    assert.deepEqual(ok(decodeDocument(testPaths,'settings.yaml',plan.files[0].bytes,testFormats)),{keep:'literal',tag:'next'});
    assert.equal(Buffer.from(src.values().next().value).toString(),file);
    const ordinary=ok(generateModule(ctx,effective(def('a',{language:'typescript',files:[{...spec,preserveFormatting:false}]})),src,{formats:testFormats}));
    assert.doesNotMatch(Buffer.from(ordinary.files[0].bytes).toString(),/# rationale/);
    const duplicate=effective(def('a',{language:'typescript',files:[spec,spec]}));
    fail(generateModule(ctx,duplicate,src,{formats:testFormats}),/preserveFormatting requires a single source/);
    const local=context({contributions:{'settings.yaml':{local:true}}},{tag:'next'});
    fail(generateModule(local,effective(def('a',{language:'typescript',files:[spec]})),src,{formats:testFormats}),/preserveFormatting requires a single source/);
    fail(parseTemplate(testPaths,'a','a.yaml',{files:[{...spec,parse:'json'}]},testFormats),/Invalid file definition/);
    fail(parseTemplate(testPaths,'a','a.yaml',{files:[{...spec,preserveFormatting:'true'}]},testFormats),/Invalid file definition/);
    const badCodec=new Map(testFormats);badCodec.set('yaml',{...testFormats.get('yaml'),editFields:(_s,b)=>value(b)});
    fail(generateModule(ctx,effective(def('a',{language:'typescript',files:[spec]})),src,{formats:badCodec}),/edit changed the merged document/);
});
