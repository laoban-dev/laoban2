import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
const {standardFileFormats,jsonFileFormat}=require('../src/structured-formats');
const testFormats=standardFileFormats(jsonFileFormat);
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,mkdir,writeFile,rm,symlink,realpath} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join,dirname} from 'node:path'
const {discoverConfiguration,canonicaliseConfiguration,canonicaliseContribution,selectContributions,mergeContributions,resolveSelectedScripts,canonicalView,authoredView,treeData,reducedEdges,configurationReferences}=require('../src/index');
const {localFileAccess}=require('@laoban/filesystem-local');
const {valueOrThrow:ok}=require('@laoban/errors');
const {standardExecutorSyntax}=require('@laoban/script-config');
const {defaultFunctions}=require('@laoban/template');
const marker=s=>'$'+'{'+s+'}'
const fixture=async(t,files)=>{
    const root=await mkdtemp(join(tmpdir(),'laoban-config-'));t.after(()=>rm(root,{recursive:true,force:true}))
    for(const [name,v] of Object.entries(files)){const path=join(root,name);await mkdir(dirname(path),{recursive:true});await writeFile(path,JSON.stringify(v))}
    const reads=[]
    const port={...localFileAccess,readBytes:async name=>{reads.push(name);return localFileAccess.readBytes(name)}}
    return {root,reads,port,load:()=>discoverConfiguration(port,join(root,'root.yaml'),testFormats)}
}
test('Haskell canonical fragments preserve partial fields and never evaluate guards',()=>{
    const authored={parents:['a'],inheritedBy:{value:marker('language'),equals:'haskell'},properties:{version:'1.0'},scripts:{check:{status:false,guard:null,script:{command:'stack test',dependsOn:[]}}}}
    const c=ok(canonicaliseContribution('example.yaml',authored))
    assert.deepEqual(c.properties,{version:'1.0'})
    assert.deepEqual(c.inheritedBy,authored.inheritedBy)
    assert.deepEqual(c.scripts.check,{defaults:{status:false,guard:{value:null}},steps:[{command:'stack test',options:{},dependsOn:[]}]})
    for(const bad of [false,{parents:null},{parents:['ok',1]},{parents:[' ']},{properties:false},{variables:[]},{variables:null},{properties:null,inheritedBy:false},{scripts:false},{scripts:null},{inheritedBy:{}},{inheritedBy:marker('language|unknown')},{scripts:{check:'global: '}},{scripts:{check:{guard:marker('name|unknown')}}}])assert.ok(canonicaliseContribution('bad',bad).errors,JSON.stringify(bad))
    assert.deepEqual(ok(configurationReferences({scripts:null,parents:['x']})),['x'])
})
test('Haskell common language vocabulary, diamond, exclusion does not prune ancestors or change context',async t=>{
    const {load,reads}=await fixture(t,{
        'root.yaml':{parents:['langs/ts','common','langs/hs.yaml'],scripts:{compile:{status:false}}},
        'common.yaml':{scripts:{compile:{description:'Compile'},test:{description:'Test'},check:{description:'Check',script:['script:compile','script:test']}}},
        'langs/ts.yaml':{parents:['../common'],inheritedBy:{value:marker('language'),equals:'typescript'},properties:{language:'haskell'},scripts:{compile:{status:true,script:'pnpm run build'},test:'pnpm test'}},
        'langs/hs.yaml':{parents:['../common.yaml'],inheritedBy:{value:marker('language'),equals:'haskell'},scripts:{compile:'global:stack build',test:'stack test'}}
    })
    const acquired=await load(),graph=ok(acquired);assert.equal(reads.length,4);assert.equal(acquired.warnings,undefined)
    const canonical=ok(canonicaliseConfiguration(graph))
    assert.deepEqual(canonical.order.map(p=>p.split(/[\\/]/).at(-1)),['common.yaml','ts.yaml','hs.yaml','root.yaml'])
    const selection=ok(selectContributions({language:'typescript'},canonical))
    assert.deepEqual(selection.map(s=>s.included),[true,true,false,true])
    const merged=mergeContributions(selection);assert.equal(merged.compile.defaults.status,false);assert.equal(merged.compile.steps[0].command,'pnpm run build')
    const scripts=ok(resolveSelectedScripts(standardExecutorSyntax,selection));assert.equal(scripts.check.steps[1].action.script,'test')
    const hs=ok(resolveSelectedScripts(standardExecutorSyntax,ok(selectContributions({language:'haskell'},canonical))));assert.equal(hs.compile.steps[0].action.scope,'workspace')
    const none=ok(selectContributions({},canonical));assert.equal(mergeContributions(none).compile.steps.length,0);assert.ok(resolveSelectedScripts(standardExecutorSyntax,none).errors)
    const keep=ok(reducedEdges(graph));assert.equal(treeData(graph,p=>p,keep).fragments[graph.root].length,2)
    assert.equal(authoredView(graph,p=>p).fragments[graph.root].value.parents.length,3)
    assert.equal(canonicalView(canonical,p=>p).order.length,4)
})
test('Haskell excluded fragments still validate; errors across independent sources accumulate',async t=>{
    const {load}=await fixture(t,{'root.yaml':{parents:['a','b']},'a.yaml':{inheritedBy:false,scripts:{x:'global: '}},'b.yaml':{inheritedBy:false,properties:null}})
    const result=canonicaliseConfiguration(ok(await load()))
    assert.equal(result.errors.length,2);assert.match(result.errors.join('\n'),/a.yaml.*command/);assert.match(result.errors.join('\n'),/b.yaml.*properties/)
})
test('Haskell compiled inheritance reuses custom registry, selection accumulates runtime errors and preserves warnings',async t=>{
    const registry=new Map(defaultFunctions);registry.set('fail',()=>({value:()=>({errors:['boom'],warnings:['notice']})}))
    const {load}=await fixture(t,{'root.yaml':{parents:['a'],inheritedBy:marker('v|fail')},'a.yaml':{inheritedBy:marker('v|fail')}})
    const canonical=ok(canonicaliseConfiguration(ok(await load()),standardExecutorSyntax,registry))
    registry.delete('fail')
    const result=selectContributions({},canonical)
    assert.equal(result.errors.length,2);assert.deepEqual(result.warnings,['notice','notice'])
})
test('Haskell native aliases, relative name roots, JSON, duplicate references, self and indirect cycles',async t=>{
    const {load,root,reads}=await fixture(t,{'root.yaml':{parents:['dir/a','dir/../dir/a.yaml','b.json']},'dir/a.yaml':{parents:['../root']},'b.json':{parents:['b.json']}})
    const result=await load(),graph=ok(result)
    assert.equal(reads.length,3);assert.equal(result.warnings.length,1)
    assert.match(canonicaliseConfiguration(graph).errors[0],/cycle/i)
    assert.match(reducedEdges(graph).warnings[0],/cycles/)
    const actual=await realpath(join(root,'dir/a.yaml'))
    await writeFile(join(root,'root.yaml'),JSON.stringify({parents:[actual,'dir/a']}))
    const abs=await load();assert.equal(ok(abs).fragments.size,2);assert.equal(abs.warnings.length,1)
    try{await symlink(actual,join(root,'alias.yaml'),'file')}catch(e){if(['EPERM','EACCES','ENOSYS'].includes(e.code))return;throw e}
    await writeFile(join(root,'root.yaml'),JSON.stringify({parents:['alias','dir/a']}))
    assert.equal(ok(await load()).fragments.size,2)
})
test('Haskell missing parent, invalid envelope and unsupported URL are acquisition failures',async t=>{
    const {load,root}=await fixture(t,{'root.yaml':{parents:['missing']}})
    assert.match((await load()).errors[0],/root.yaml.*missing/)
    await writeFile(join(root,'root.yaml'),JSON.stringify({parents:[null]}))
    assert.match((await load()).errors[0],/parents/)
    await writeFile(join(root,'root.yaml'),JSON.stringify({parents:['https://example.org/a']}))
    assert.match((await load()).errors[0],/URL acquisition is unsupported/)
})

test('configuration identity uses the filesystem port rather than the host process platform',async()=>{
    const {identifyLocalName}=require('../src');
    const path='C:/Repo/Root.yaml',seen=[];
    const files={inspect:async()=> 'file',paths:require('@laoban/filesystem-local').nativePathOperations,canonicalPath:async()=>path,pathIdentity:p=>{seen.push(p);return p.toLowerCase();}};
    assert.equal(ok(await identifyLocalName(files,path)),'c:/repo/root.yaml');
    assert.deepEqual(seen,[path]);
    assert.equal(ok(await identifyLocalName({...files,pathIdentity:p=>p},path)),path);
});
