import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
// Ported from Haskell InitSpec: names, plans, memory preflight, directory
// selection, live edits, native install and force. Plus built-in ZIP catalogue.
import {test} from 'node:test';
import assert from 'node:assert/strict';
const {validProjectName,validDemoName,planInstallation,initialisationPlan,initialisationPlanAll,install,initialise}=require('../src/index');

const file=(path,contents)=>({path,bytes:Buffer.from(contents),modifiedAt:new Date(2000,0,1)});
const config=file('.laoban/laoban.yaml','parents: []\n');
const good=[file('src/main.ts','hello'),config];
const source=files=>({listDemos:async()=>({value:['typescript']}),loadDemo:async name=>name==='typescript'?{value:files}:{errors:['Unknown demo']}});
const plan=files=>{const result=planInstallation(files);assert.ok(result.value,result.errors?.join(';'));return result.value;};
test('project names are portable single directory names with an explicit dot opt-in',()=>{
    for(const name of ['.','my-app','typescript','My App','project.v2','my_thing'])assert.equal(validProjectName(name),true,name);
    for(const name of ['', '..','../outside','a/b','a\\b','/absolute','C:demo','CON','NUL.txt','.git','a.','a ','a:b'])assert.equal(validProjectName(name),false,name);
});
test('Haskell demo names, portable paths, stable ordering, file/parent ambiguity and case collisions',()=>{
    for(const name of ['standard','typescript','x-123'])assert.equal(validDemoName(name),true,name);
    for(const name of ['', '../outside','a/b','a\\b','C:demo','CON','nul','TypeScript','com1','lpt9'])assert.equal(validDemoName(name),false,name);
    assert.deepEqual(plan(good).files.map(f=>f.path),['.laoban/laoban.yaml','src/main.ts']);
    for(const path of ['', '/outside','../outside','src/../outside','src//main','src/','C:/outside','\\\\server\\share','a\\b','a/./b','a/CON.txt','a/nul','a/name.','a/name ','.git/config','A/.GIT/hooks/post-checkout','a/b:stream','a/b?c','a/COM¹.txt','a/CON .txt','a/\x00b','a/\x1fb','a/CONIN$']){
        assert.ok(planInstallation([config,file(path,'x')]).errors,path);
    }
    for(const pairs of [['repeat','repeat'],['repeat','REPEAT'],['src','SRC/main'],['src/a','SRC/b']]){
        assert.ok(planInstallation([config,...pairs.map(p=>file(p,'x'))]).errors,pairs.join(','));
    }
    assert.ok(planInstallation([file('main.ts','source')]).errors);
    const mutable=good.map(f=>({...f}));const validated=plan(mutable);mutable[0].path='../outside';
    assert.equal(validated.files[1].path,'src/main.ts');
});
function memory(entries=[]){
    const map=new Map(entries),mutations=[];
    const set=(path,data)=>{mutations.push(path);map.set(path,data);};
    return {map,mutations,destination:{
        inspect:async path=>map.has(path)?(typeof map.get(path)==='string'?map.get(path):'file'):undefined,
        createDirectory:async path=>set(path,'directory'),writeNewFile:async(path,bytes)=>set(path,Buffer.from(bytes)),
        replaceExistingFile:async(path,bytes)=>set(path,Buffer.from(bytes))
    }};
}
test('Haskell memory source/destination: complete preflight, default refuses, force preserves unrelated entries',async()=>{
    const {destination,map}=memory();
    const result=await initialise(destination,source(good),'typescript');
    assert.deepEqual(result.value,['.laoban/laoban.yaml','src/main.ts']);assert.equal(map.get('src'),'directory');assert.equal(map.get('src/main.ts').toString(),'hello');
    for(const policy of ['reject','replace']){
        for(const collision of [[['src',Buffer.from('occupied')]],[['src','symlink']],[['src','directory'],['src/main.ts','directory']],[['src','directory'],['src/main.ts','symlink']]]){
            const m=memory(collision);assert.ok((await initialise(m.destination,source(good),'typescript',policy)).errors);assert.deepEqual(m.mutations,[]);
        }
        const m=memory();assert.ok((await initialise(m.destination,source([config,file('../outside','x')]),'typescript',policy)).errors);assert.deepEqual(m.mutations,[]);
    }
    const m=memory([['.laoban','directory'],['.laoban/laoban.yaml',Buffer.from('old')],['notes.txt',Buffer.from('keep')]]);
    assert.match((await initialise(m.destination,source(good),'typescript')).errors[0],/--force/);assert.deepEqual(m.mutations,[]);
    assert.deepEqual((await initialise(m.destination,source(good),'typescript','replace')).value,result.value);
    assert.equal(m.map.get('notes.txt').toString(),'keep');assert.equal(m.map.get('.laoban/laoban.yaml').toString(),'parents: []\n');
    assert.ok((await initialisationPlan(source(good),'../outside')).errors);
});
test('all demos use one sorted parent plan and preflight every child before mutation',async()=>{
    const demoSource={
        listDemos:async()=>({value:['zeta','alpha'],warnings:['catalogue warning']}),
        loadDemo:async name=>({value:[config,file('src/main.ts',name)],warnings:[name+' warning']})
    };
    const result=await initialisationPlanAll(demoSource);
    assert.deepEqual(result.warnings,['catalogue warning','alpha warning','zeta warning']);
    assert.deepEqual(result.value.files.map(f=>f.path),['alpha/.laoban/laoban.yaml','alpha/src/main.ts','zeta/.laoban/laoban.yaml','zeta/src/main.ts']);
    const blocked=memory([['zeta','directory'],['zeta/src','directory'],['zeta/src/main.ts',Buffer.from('old')]]);
    assert.ok((await install(blocked.destination,result.value)).errors);
    assert.deepEqual(blocked.mutations,[]);
    const successful=memory([['notes.txt',Buffer.from('keep')]]);
    assert.ok((await install(successful.destination,result.value)).value);
    assert.equal(successful.map.get('alpha/src/main.ts').toString(),'alpha');
    assert.equal(successful.map.get('zeta/src/main.ts').toString(),'zeta');
    assert.ok((await install(successful.destination,result.value,'replace')).value);
    assert.equal(successful.map.get('notes.txt').toString(),'keep');
    for(const names of [[],['alpha','alpha'],['../escape'],['.']]){
        const failed=await initialisationPlanAll({listDemos:async()=>({value:names}),loadDemo:async()=>{throw Error('Must not acquire invalid catalogue');}});
        assert.ok(failed.errors);
        assert.doesNotMatch(failed.errors.join(' '),/Must not acquire/);
    }
    const missing=await initialisationPlanAll({...demoSource,loadDemo:async name=>({value:name==='zeta'?[file('not-a-project','x')]:good})});
    assert.ok(missing.errors);
    const badPath=await initialisationPlanAll({...demoSource,loadDemo:async name=>({value:name==='zeta'?[config,file('../escape','x')]:good})});
    assert.ok(badPath.errors);
});
