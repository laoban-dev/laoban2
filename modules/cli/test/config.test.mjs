const sourcePreload=['--conditions=development',createRequire(import.meta.url).resolve('ts-node/dist/bin.js'),'--transpile-only','--project',fileURLToPath(new URL('../../../tsconfig.json',import.meta.url))];
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join,dirname,resolve} from 'node:path'
import {fileURLToPath} from 'node:url'
const {registerCommands}=require('../src/commands');
const {memoryCommand,memoryCli,invokeMemoryAction}=require('@laoban/cli-transport');
const {newMemoryOutput}=require('@laoban/observability');
const cli=fileURLToPath(new URL('../src/index.ts',import.meta.url))
const run=(cwd,...args)=>spawnSync(process.execPath,[...sourcePreload,cli,'config',...args],{cwd,encoding:'utf8'})
const json=result=>{assert.equal(result.status,0,result.stderr);return JSON.parse(result.stdout)}
const fixture=async t=>{
    const root=await mkdtemp(join(tmpdir(),'laoban-config-cli-'));t.after(()=>rm(root,{recursive:true,force:true}))
    const write=async(name,v)=>{const path=join(root,name);await mkdir(dirname(path),{recursive:true});await writeFile(path,JSON.stringify(v))}
    await write('.laoban/laoban.yaml',{parents:['common','lang']})
    await write('.laoban/common.yaml',{scripts:{compile:{description:'Compile'}}})
    await write('.laoban/lang.yaml',{parents:['common'],inheritedBy:{value:'${language}',equals:'typescript'},scripts:{compile:'pnpm run build'}})
    const deep=join(root,'modules','a');await mkdir(deep,{recursive:true})
    await write('modules/a/context.json',{language:'typescript'})
    return {root,deep,write}
}
test('Haskell config CLI stages, workspace discovery, reduction, explicit roots and contexts',async t=>{
    const {root,deep,write}=await fixture(t)
    const tree=json(run(deep,'tree','--json'))
    assert.equal(tree.root,'.laoban/laoban.yaml');assert.equal(tree.fragments[tree.root].length,1)
    assert.equal(json(run(deep,'tree','--no-reduction','--json')).fragments[tree.root].length,2)
    const text=run(deep,'tree');assert.match(text.stdout,/lang.yaml/);assert.equal(text.stderr,'')
    const raw=json(run(deep,'view','--stage','fragments','--json'));assert.equal(raw.fragments[raw.root].value.parents.length,2)
    const canonical=json(run(deep,'view','--json'));assert.deepEqual(canonical.order,['.laoban/common.yaml','.laoban/lang.yaml','.laoban/laoban.yaml'])
    const merged=json(run(deep,'view','--stage','merged','--json'));assert.equal(merged.scripts.compile.steps.length,0)
    const effective=json(run(deep,'view','--stage','effective','--context','context.json','--json'))
    assert.equal(effective.scripts.compile.steps[0].action.command,'pnpm run build');assert.deepEqual(effective.contributions.map(c=>c.included),[true,true,true])
    const human=run(deep,'view','--stage','effective','--context','context.json');assert.equal(human.status,0,human.stderr);assert.match(human.stdout,/command: pnpm run build/)
    await write('alternate.json',{scripts:{x:{description:'X',script:'echo x'}}})
    assert.equal(json(run(deep,'view','--file',join(root,'alternate.json'),'--json')).root,'alternate.json')
    assert.equal(json(run(deep,'view','--directory',root,'--file','alternate.json','--json')).root,'alternate.json')
    for(const args of [['view','--stage','invalid'],['view','--context','context.json'],['view','--stage','effective'],['tree','--directory','missing']]){
        const r=run(deep,...args,'--json');assert.notEqual(r.status,0,args.join(' '));assert.equal(r.stdout,'');assert.ok(r.stderr)
    }
    await write('modules/a/context.json',false)
    assert.match(run(deep,'view','--stage','merged','--context','context.json').stderr,/context object/)
})
test('Haskell raw inspection tolerates invalid scripts and cycles; canonical errors fail; warnings on stderr only',async t=>{
    const {deep,write}=await fixture(t)
    await write('.laoban/lang.yaml',{parents:['laoban','laoban.yaml'],scripts:{bad:'global: '}})
    const raw=run(deep,'view','--stage','fragments','--json');assert.equal(raw.status,0,raw.stderr);assert.match(raw.stderr,/Warning: .*repeated reference/)
    const tree=run(deep,'tree','--json');assert.equal(tree.status,0,tree.stderr);assert.match(tree.stderr,/reduction skipped/);JSON.parse(tree.stdout)
    assert.match(run(deep,'tree','--no-reduction').stdout,/\(cycle\)/)
    const canonical=run(deep,'view','--json');assert.notEqual(canonical.status,0);assert.equal(canonical.stdout,'');assert.match(canonical.stderr,/Dependency cycle/);assert.match(canonical.stderr,/empty command/)
    await write('modules/a/.laoban/something.yaml',{})
    assert.match(run(deep,'tree').stderr,/Missing workspace configuration/)
})
test('declarative config port runs through memory adapter; no Commander or native filesystem',async()=>{
    const root=memoryCommand('laoban'),output=newMemoryOutput(),error=newMemoryOutput(),reads=[]
    const cwd=process.platform==='win32'?resolve('memory-project').toLowerCase():resolve('memory-project'),config=join(cwd,'.laoban','laoban.yaml')
    const dirs=new Set([cwd,join(cwd,'.laoban')])
    const files={canonicalPath:async p=>p,inspect:async p=>dirs.has(p)?'directory':p===config?'file':undefined,
        readBytes:async p=>{reads.push(p);return new TextEncoder().encode('{}')}}
    registerCommands(memoryCli,root,{cwd:()=>cwd,output:output.write,error:error.write,loadWorkspace:async()=>{throw Error('not knowledge')},configFiles:files,loadProject:async()=>{throw Error('not modules')},zip:async()=>{throw Error('not zip')}})
    const cmd=root.children.find(c=>c.name==='config').children.find(c=>c.name==='view')
    assert.ok(cmd.options.some(o=>o.flags==='--stage <stage>'));assert.deepEqual(reads,[])
    await invokeMemoryAction(cmd,[],{json:true});assert.deepEqual(reads,[process.platform==='win32'?config.toLowerCase():config])
    assert.equal(JSON.parse(output.read()).root,'.laoban/laoban.yaml')
})
