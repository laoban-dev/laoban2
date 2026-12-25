import {createRequire as requireFormats} from 'node:module';
const testFormats=requireFormats(import.meta.url)('@laoban/config-discovery').standardFileFormats(requireFormats(import.meta.url)('@laoban/yaml-format').yamlFileFormat);
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {join,dirname,resolve} from 'node:path'
import {registerCommands, memoryCommand, memoryCli, invokeMemoryAction, newMemoryOutput, run, json, fixture} from '../test-support/config-fixture.mjs';

test('Haskell raw inspection tolerates invalid scripts and cycles; canonical errors fail; warnings on stderr only',async t=>{
    const {deep,write}=await fixture(t)
    await write('.laoban/lang.yaml',{parents:['laoban','laoban.yaml'],scripts:{bad:'global: '}})
    const raw=await run(deep,'view','--stage','fragments','--json');assert.equal(raw.status,0,raw.stderr);assert.match(raw.stderr,/Warning: .*repeated reference/)
    const tree=await run(deep,'tree','--json');assert.equal(tree.status,0,tree.stderr);assert.match(tree.stderr,/reduction skipped/);JSON.parse(tree.stdout)
    assert.match((await run(deep,'tree','--no-reduction')).stdout,/\(cycle\)/)
    const canonical=await run(deep,'view','--json');assert.notEqual(canonical.status,0);assert.equal(canonical.stdout,'');assert.match(canonical.stderr,/Dependency cycle/);assert.match(canonical.stderr,/empty command/)
    await write('modules/a/.laoban/something.yaml',{})
    assert.match((await run(deep,'tree')).stderr,/Missing workspace configuration/)
})

test('declarative config port runs through memory adapter; no Commander or native filesystem',async()=>{
    const root=memoryCommand('laoban'),output=newMemoryOutput(),error=newMemoryOutput(),reads=[]
    const cwd=process.platform==='win32'?resolve('memory-project').toLowerCase():resolve('memory-project'),config=join(cwd,'.laoban','laoban.yaml')
    const dirs=new Set([cwd,join(cwd,'.laoban')])
    const files={paths:requireFormats(import.meta.url)('@laoban/filesystem-local').nativePathOperations,canonicalPath:async p=>p,pathIdentity:p=>p,inspect:async p=>dirs.has(p)?'directory':p===config?'file':undefined,
        readBytes:async p=>{reads.push(p);return new TextEncoder().encode('{}')}}
    registerCommands(memoryCli,root,{formats:testFormats,cwd:()=>cwd,output:output.write,error:error.write,loadWorkspace:async()=>{throw Error('not knowledge')},configFiles:files,loadProject:async()=>{throw Error('not modules')},zip:async()=>{throw Error('not zip')}})
    const cmd=root.children.find(c=>c.name==='config').children.find(c=>c.name==='view')
    assert.ok(cmd.options.some(o=>o.flags==='--stage <stage>'));assert.deepEqual(reads,[])
    await invokeMemoryAction(cmd,[],{json:true});assert.deepEqual(reads,[process.platform==='win32'?config.toLowerCase():config])
    assert.equal(JSON.parse(output.read()).root,'.laoban/laoban.yaml')
})
