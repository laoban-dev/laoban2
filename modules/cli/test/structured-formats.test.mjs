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
