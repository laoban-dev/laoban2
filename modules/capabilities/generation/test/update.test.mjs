import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {mkdtemp,mkdir,writeFile,readFile,rm,symlink,access,stat} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
const require=createRequire(import.meta.url);
const testFormats=require('@laoban/config-discovery').standardFileFormats();
const {valueOrThrow:ok}=require('@laoban/errors');
const {decideFileUpdate,planModuleUpdate,captureModuleUpdate,applyUpdates,validateUpdateTargets,sameObservation,prepareUpdates}=require('../src/index');
const {localUpdateAccess}=require('../src/local');
const {inspectLocalPath,readLocalBinaryFile,readLocalDirectoryEntries}=require('@laoban/filesystem-local');
const file=(target,content,ownership='managed')=>({target,bytes:Buffer.from(content),ownership,sources:[]});
const missing={kind:'missing'};
const existing=content=>({kind:'file',bytes:Buffer.from(content)});
const fail=(r,p)=>assert.match(r.errors?.join('\n')??'',p);
const plan=(files,initialise=[])=>({files,initialise});
const group=(whenMissing,files)=>({whenMissing,files});
const memory=(initial=[])=>{
    const store=new Map(initial),writes=[],reads=[];
    return {store,writes,reads,access:{observe:async(d,t)=>{reads.push(d+'/'+t);return store.get(d+'/'+t)??missing;},
        write:async(d,t,b,expected)=>{
            const path=d+'/'+t;assert.ok(sameObservation(store.get(path)??missing,expected));writes.push(path);store.set(path,existing(b));
        }}};
};

test('ownership action matrix, equality, copy isolation and idempotence law',()=>{
    const contents=['','a','b','\0','€',Buffer.from([0,255,1])];
    for(const owner of ['managed','create-if-missing'])for(const a of contents)for(const b of contents){
        const generated=file('x',a,owner), current=existing(b);
        const same=Buffer.from(a).equals(Buffer.from(b));
        const first=ok(decideFileUpdate(generated,current));
        assert.equal(first.action,same?'unchanged':owner==='managed'?'replace':'preserve');
        const final=first.action==='replace'?existing(first.bytes):current;
        assert.ok(['unchanged','preserve'].includes(ok(decideFileUpdate(generated,final)).action));
        const created=ok(decideFileUpdate(generated,missing));
        assert.equal(created.action,'create');
        assert.equal(ok(decideFileUpdate(generated,existing(created.bytes))).action,'unchanged');
        if(created.bytes.length){const original=generated.bytes[0];created.bytes[0]^=255;assert.equal(generated.bytes[0],original);}
    }
    fail(decideFileUpdate(file('x','a'),{kind:'directory'}),/ordinary file/);
});
test('pure planner plans deterministic ordinary and conditional initialisation, skips whole inactive group',()=>{
    const generated=plan([file('m','next'),file('p','next','create-if-missing'),file('u','same')],[
        group('index',[file('index','start','create-if-missing'),file('helper','helper','create-if-missing')]),
        group('done',[file('not-observed','other','create-if-missing')])
    ]);
    const snapshot=new Map([['m',existing('old')],['p',existing('user')],['u',existing('same')],['index',missing],
        ['helper',existing('custom')],['done',existing('done')]]);
    const before=JSON.stringify([...snapshot]);
    const result=ok(planModuleUpdate('m','.', 't',generated,snapshot));
    assert.deepEqual(result.files.map(f=>[f.target,f.action]),[['m','replace'],['p','preserve'],['u','unchanged'],
        ['helper','preserve'],['index','create'],['not-observed','skip-initialised']]);
    assert.equal(result.observations.has('not-observed'),false);
    assert.equal(JSON.stringify([...snapshot]),before);
    assert.deepEqual(ok(planModuleUpdate('m','.', 't',generated,new Map([...snapshot].reverse()))),result);
    snapshot.get('m').bytes[0]=0;assert.equal(result.observations.get('m').bytes[0],111);
});
test('algebraic disjoint-plan composition: independent files compose without affecting decisions',()=>{
    const cases=[missing,existing('a'),existing('b')];
    for(const a of cases)for(const b of cases)for(const c of cases){
        const files=[file('a','a'),file('b','a','create-if-missing'),file('c','b')];
        const snapshot=new Map([['a',a],['b',b],['c',c]]);
        const p=fs=>ok(planModuleUpdate('m','.', 't',plan(fs),snapshot));
        assert.deepEqual(p(files).files,[...p(files.slice(0,1)).files,...p(files.slice(1)).files]);
        assert.deepEqual([...p([...files].reverse()).files].reverse(),p(files).files);
    }
});
test('invalid plans reject traversal, reserved targets, aliases, parents, missing observations and ambiguous sentinels',()=>{
    for(const path of ['../x','a/../b','.laoban/x','module.laoban.yaml','a\\b','C:/x'])
        fail(validateUpdateTargets(plan([file(path,'x')])),/Unsafe|Reserved/);
    for(const pair of [['a','A'],['a','a/b'],['A/x','a/y']])
        fail(validateUpdateTargets(plan(pair.map(p=>file(p,'x')))),/Conflicting|collision|Ambiguous/);
    fail(planModuleUpdate('m','.', 't',plan([file('x','a')]),new Map()),/Missing target observation/);
    fail(validateUpdateTargets(plan([],[group('x',[file('x','a')])])),/create-if-missing/);
    fail(validateUpdateTargets(plan([file('x','a')],[group('x',[file('y','a','create-if-missing')])])),/outside its own group/);
});
test('preflight does not mutate, update never deletes unrelated entries, replan is idempotent',async()=>{
    const m=memory([['./preserved',existing('user')],['./unrelated',existing('keep')],['./done',existing('done')]]);
    const generated=plan([file('ordinary','new'),file('preserved','new','create-if-missing')],[
        group('index',[file('index','start','create-if-missing'),file('helper','help','create-if-missing')]),
        group('done',[file('skipped','x','create-if-missing')])]);
    const acquire=()=>captureModuleUpdate(m.access,'m','.', 't',generated);
    const first=ok(await acquire());
    assert.equal(m.writes.length,0);assert.ok(!m.reads.includes('./skipped'));
    assert.deepEqual(ok(await applyUpdates(m.access,{modules:[first]})),['ordinary','helper','index']);
    assert.deepEqual(m.writes,['./ordinary','./helper','./index']);
    assert.equal(Buffer.from(m.store.get('./preserved').bytes).toString(),'user');
    assert.equal(Buffer.from(m.store.get('./unrelated').bytes).toString(),'keep');
    assert.deepEqual(ok(await applyUpdates(m.access,{modules:[ok(await acquire())]})),[]);
});
test('stale snapshot in a later module prevents all writes, including changed sentinels',async()=>{
    const m=memory();
    const a=ok(await captureModuleUpdate(m.access,'a','a','t',plan([file('a','a')])));
    const b=ok(await captureModuleUpdate(m.access,'b','b','t',plan([],[group('sentinel',[file('b','b','create-if-missing')])])));
    m.store.set('b/sentinel',existing('new'));
    fail(await applyUpdates(m.access,{modules:[a,b]}),/stale.*b\/sentinel/);
    assert.deepEqual(m.writes,[]);
});
test('local adapter protects nested ownership, links, occupied parents and case aliases; performs actual binary updates',async t=>{
    const root=await mkdtemp(join(tmpdir(),'laoban-update-'));t.after(()=>rm(root,{recursive:true,force:true}));
    await mkdir(join(root,'module'));await writeFile(join(root,'module','module.laoban.yaml'),'name: module');
    await writeFile(join(root,'module','old'),Buffer.from([1,2,3]));
    await writeFile(join(root,'module','untouched'),'untouched');
    await mkdir(join(root,'module','nested'));await writeFile(join(root,'module','nested','module.laoban.yaml'),'name: nested');
    await mkdir(join(root,'module','workspace','.laoban'),{recursive:true});
    const a=localUpdateAccess(root,inspectLocalPath,readLocalBinaryFile,readLocalDirectoryEntries);
    await assert.rejects(a.observe('module','nested/x'),/ownership boundary/);
    await assert.rejects(a.observe('module','workspace/x'),/ownership boundary/);
    await assert.rejects(a.observe('module','old/child'),/ancestor/);
    await assert.rejects(a.observe('module','OLD'),/spelling/);
    await assert.rejects(a.observe('module','../x'),/Unsafe/);
    try{
        await symlink(join(root,'module','nested'),join(root,'module','linked'),process.platform==='win32'?'junction':'dir');
        await assert.rejects(a.observe('module','linked/x'),/Nonordinary/);
    }catch(e){if(!['EPERM','EACCES'].includes(e.code))throw e;}
    const generated=plan([file('old',Buffer.from([0,255,4])),file('src/sub/new','new'),file('untouched','not changed','create-if-missing')]);
    const p=ok(await captureModuleUpdate(a,'module','module','t',generated));
    await assert.rejects(access(join(root,'module','src')));
    assert.deepEqual(ok(await applyUpdates(a,{modules:[p]})),['module/old','module/src/sub/new']);
    assert.deepEqual(await readFile(join(root,'module','old')),Buffer.from([0,255,4]));
    assert.equal(await readFile(join(root,'module','src','sub','new'),'utf8'),'new');
    assert.equal(await readFile(join(root,'module','untouched'),'utf8'),'untouched');
    assert.deepEqual(ok(await applyUpdates(a,{modules:[ok(await captureModuleUpdate(a,'module','module','t',generated))]})),[]);
});

test('workspace planning reuses one source snapshot, propagates warnings and blocks late failures',async()=>{
    const {parseTemplate,resolveTemplates}=require('@laoban/template-config');
    const template=ok(parseTemplate('base',join(tmpdir(),'template.yaml'),{language:'custom',files:['shared.txt']},testFormats));
    const effective=ok(resolveTemplates(new Map([['base',template]]))).effective.get('base');
    const context=(name,directory)=>({module:{name,directory,language:'custom',description:null,authored:{},effectiveTemplate:effective,dependencies:{links:new Set(),devLinks:new Set(),peerLinks:new Set()}},variables:{}});
    let reads=0;
    const files={inspect:async()=> 'file',readBytes:async()=>{reads++;return Buffer.from('shared '+reads);}};
    const m=memory();
    const languages=new Map([['custom',()=>({value:{variables:{},files:new Map()},warnings:['language warning']})]]);
    const result=await prepareUpdates(files,m.access,[context('b','b'),context('a','a')],{formats:testFormats,languages});
    assert.equal(reads,1);assert.deepEqual(result.warnings,['language warning','language warning']);
    assert.deepEqual(ok(result).modules.map(m=>[m.name,Buffer.from(m.files[0].bytes).toString()]),[['a','shared 1'],['b','shared 1']]);
    assert.deepEqual(m.writes,[]);
    m.store.set('b/shared.txt',{kind:'directory'});
    const bad=await prepareUpdates(files,m.access,[context('a','a'),context('b','b')],{formats:testFormats,languages});
    fail(bad,/ordinary file/);assert.deepEqual(bad.warnings,['language warning','language warning']);assert.deepEqual(m.writes,[]);
});
