import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {mkdtemp,mkdir,writeFile,readFile,rm,access} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,dirname} from 'node:path';
import {runCli} from '../test-support/cli-fixture.mjs';
const require=createRequire(import.meta.url);
const {value,errors}=require('@laoban/errors');
const {standardFileFormats}=require('@laoban/config-discovery');

test('composition root registry reaches explicit, folder and module override catalogues plus update and script planning',async t=>{
    const root=await mkdtemp(join(tmpdir(),'laoban-codecs-'));t.after(()=>rm(root,{recursive:true,force:true}));
    const write=async(path,data)=>{const file=join(root,path);await mkdir(dirname(file),{recursive:true});await writeFile(file,typeof data==='string'?data:JSON.stringify(data));};
    await write('.laoban/laoban.yaml',{name:'example',templates:{base:'templates/base.yaml'},scripts:{probe:{description:'probe',script:'file:pwd'}}});
    const descriptor={language:'custom',files:[{file:'input',target:'out',parse:'prefixed'}]};
    await write('.laoban/templates/base.yaml',descriptor);
    await write('.laoban/templates/input','!{"source":"base"}');
    await write('alternate/base/template.yaml',descriptor);
    await write('alternate/base/input','!{"source":"alternate"}');
    await write('a/module.laoban.yaml',{name:'a',template:'base'});
    await write('b/module.laoban.yaml',{name:'b',template:'base',templates:'alternate'});
    const codec={
        parse:(_source,bytes)=>{const text=Buffer.from(bytes).toString();return text.startsWith('!')?value(JSON.parse(text.slice(1))):errors('missing prefix');},
        serialise:document=>value(Buffer.from('!'+JSON.stringify(document)))
    };
    const formats=new Map([...standardFileFormats(),['prefixed',codec]]);
    const run=(...args)=>runCli(root,args,{},formats);
    const success=async(...args)=>{const result=await run(...args);assert.equal(result.status,0,result.stderr);return result;};
    await success('admin','templates','--json');
    await success('probe','--dry-run');
    await success('update','--dry-run');
    await assert.rejects(access(join(root,'a','out')));
    await success('update');
    assert.equal(await readFile(join(root,'a','out'),'utf8'),'!{"source":"base"}');
    assert.equal(await readFile(join(root,'b','out'),'utf8'),'!{"source":"alternate"}');
    const bad=await runCli(root,['update','--dry-run']);
    assert.notEqual(bad.status,0);assert.match(bad.stderr,/Invalid file definition/);
    await write('.laoban/laoban.yaml',{name:'example',templates:'folder'});
    await write('.laoban/folder/base/template.yaml',descriptor);
    await write('.laoban/folder/base/input','!{"source":"folder"}');
    await success('update');
    assert.equal(await readFile(join(root,'a','out'),'utf8'),'!{"source":"folder"}');
    assert.equal(await readFile(join(root,'b','out'),'utf8'),'!{"source":"alternate"}');
});

test('replacing codecs at composition root controls all structured acquisition and version writes',async t=>{
    const root=await mkdtemp(join(tmpdir(),'laoban-codecs-replace-'));t.after(()=>rm(root,{recursive:true,force:true}));
    const write=async(path,content)=>{const file=join(root,path);await mkdir(dirname(file),{recursive:true});await writeFile(file,content);};
    const prefixed=(prefix,doc)=>prefix+JSON.stringify(doc);
    const yaml=(path,doc)=>write(path,prefixed('@yaml:',doc));
    await yaml('.laoban/laoban.yaml',{name:'example',parents:['shared.third'],templates:{base:'templates/base.third'}});
    await write('.laoban/shared.third',prefixed('@third:',{scripts:{probe:{description:'probe',script:'file:pwd'}}}));
    await write('.laoban/templates/base.third',prefixed('@third:',{language:'custom',files:[{file:'source',target:'out.json',parse:'json'}]}));
    await write('.laoban/templates/source',prefixed('@json:',{source:'replacement'}));
    await yaml('.laoban/components.yaml',{});
    await yaml('.laoban/config.yaml',{localWorkers:1});
    await yaml('.laoban/version.yaml',{version:'1.0.0',alpha:0,beta:0,rc:0});
    await yaml('a/module.laoban.yaml',{name:'a',template:'base'});
    await write('context.json',prefixed('@json:',{}));
    const calls=[];
    const codec=name=>({
        parse:(source,bytes)=>{calls.push([name,source.replace(/\\/g,'/')]);const text=Buffer.from(bytes).toString(),prefix='@'+name+':';return text.startsWith(prefix)?value(JSON.parse(text.slice(prefix.length))):errors('missing '+prefix+' in '+source);},
        serialise:document=>value(Buffer.from(prefixed('@'+name+':',document)))
    });
    const formats=new Map(['json','yaml','third'].map(name=>[name,codec(name)]));
    const run=async(...args)=>{const r=await runCli(root,args,{},formats);assert.equal(r.status,0,r.stderr);return r;};
    await run('config','view','--stage','effective','--context','context.json','--json');
    await run('admin','modules','--json');
    await run('admin','templates','--json');
    await run('probe','--dry-run');
    await run('update','--patch');
    assert.equal(await readFile(join(root,'a/out.json'),'utf8'),prefixed('@json:',{source:'replacement'}));
    assert.equal(await readFile(join(root,'.laoban/version.yaml'),'utf8'),prefixed('@yaml:',{version:'1.0.1',alpha:0,beta:0,rc:0}));
    await run('update','--dry-run');
    for(const [name,file] of [
        ['yaml','.laoban/laoban.yaml'],['yaml','.laoban/components.yaml'],['yaml','a/module.laoban.yaml'],
        ['yaml','.laoban/config.yaml'],['yaml','.laoban/version.yaml'],['third','.laoban/shared.third'],
        ['third','.laoban/templates/base.third'],['json','context.json'],['json','.laoban/templates/source']
    ])assert.ok(calls.some(([codec,source])=>codec===name&&source.endsWith('/'+file)),name+' '+file);
    const standard=await runCli(root,['update','--dry-run']);
    assert.notEqual(standard.status,0);
});
