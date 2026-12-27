import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,readdir,rm,symlink} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,dirname} from 'node:path';
import {runCli} from '../test-support/cli-fixture.mjs';

async function fixture(t){
    const root=await mkdtemp(join(tmpdir(),'laoban-migration-'));
    t.after(()=>rm(root,{recursive:true,force:true}));
    const write=async(path,doc)=>{
        const p=join(root,path);await mkdir(dirname(p),{recursive:true});await writeFile(p,typeof doc==='string'?doc:JSON.stringify(doc));
    };
    const legacy=(dir,name=dir,template='node')=>write(dir+'/package.details.json',{name,template,links:[],guards:{publish:true},packageJson:{}});
    const current=(dir,name=dir)=>write(dir+'/module.laoban.yaml',{name,language:'typescript'});
    const run=(...args)=>runCli(root,['admin','migration','status',...args]);
    const json=async(...args)=>{const result=await run('--json',...args);assert.equal(result.status,0,result.stderr);return JSON.parse(result.stdout);};
    const start=async()=>{await write('laoban.json',{templates:{node:'templates/node'},scripts:{pwd:{}}});
        await write('templates/node/.template.json',{files:[{file:'package.json',templated:'${}',postProcess:'packageJson(@laoban@/templates/javascript/package.json)'}]});
        await write('templates/node/package.json','{}');};
    const startNew=()=>write('.laoban/laoban.yaml',{name:'example'});
    return {root,write,legacy,current,run,json,start,startNew};
}
const codes=s=>s.diagnostics.map(d=>d.code);
const states=s=>Object.fromEntries(s.modules.map(m=>[m.directory,m.state]));
const snapshot=async root=>{
    const data={};
    async function walk(path=''){
        for(const entry of await readdir(join(root,path),{withFileTypes:true})){
            const key=path?path+'/'+entry.name:entry.name;
            if(entry.isDirectory()){data[key]='directory';await walk(key);}
            else if(entry.isFile())data[key]=(await readFile(join(root,key))).toString('base64');
        }
    }
    await walk();return data;
};

test('legacy-only discovery from a module, summary/full/json and no filesystem mutation',async t=>{
    const f=await fixture(t);await f.start();await f.legacy('modules/a','a');await f.legacy('modules/b','b');await f.write('version.txt','1.2.3\r\n');
    const before=await snapshot(f.root);
    const s=await f.json('--directory',join(f.root,'modules/a'));
    assert.deepEqual(await f.json('-d',join(f.root,'modules/a')),s);
    assert.equal(s.status,'not-started');assert.equal(s.readiness.state,'not-started');assert.equal(s.legacyCleanup,'pending');
    assert.equal(s.project.state,'legacy-only');assert.equal(s.version.legacy.version,'1.2.3');
    assert.deepEqual(states(s),{'modules/a':'legacy-only','modules/b':'legacy-only'});
    assert.deepEqual(s.summary.modules,{legacy:2,current:0,both:0,legacyOnly:2,newOnly:0,invalid:0,conflict:0});
    assert.deepEqual(s.templates.legacy,[{name:'node',path:'templates/node/.template.json',state:'valid',sources:['package.json']}]);
    assert.deepEqual(s.legacyScripts,[{name:'pwd',from:'laoban.json'}]);
    assert.ok(s.legacyTemplateReferences.some(r=>r.kind==='post-processor'&&r.state==='bundled'));
    assert.ok(!codes(s).includes('unresolved-post-processor-input'));
    const summary=await f.run();assert.match(summary.stdout,/Migration status: Not started/);assert.match(summary.stdout,/Module descriptors\s+2\s+0/);
    assert.doesNotMatch(summary.stdout,/modules\/a\/package.details.json/);
    const full=await f.run('--full');assert.match(full.stdout,/modules\/a\/package.details.json/);assert.match(full.stdout,/post-processor, bundled/);
    assert.deepEqual(await snapshot(f.root),before);
});

test('status directs users to focused diagnostics only when findings exist',async t=>{
    const f=await fixture(t);await f.start();await f.legacy('modules/healthy');
    const clean=await f.json();assert.equal(clean.diagnostics.length,0,JSON.stringify(clean.diagnostics));
    const summary=await f.run();assert.equal(summary.status,0,summary.stderr);
    assert.match(summary.stdout,/Diagnostics: 0 error\(s\), 0 warning\(s\)/);
    assert.doesNotMatch(summary.stdout,/Run with --diagnostics|Run with --full/);
    const empty=await f.run('--diagnostics');assert.equal(empty.status,0,empty.stderr);
    assert.match(empty.stdout,/No migration diagnostics\./);
    assert.doesNotMatch(empty.stdout,/Module descriptors|Modules:|Run with --diagnostics|Run with --full/);
    const help=await f.run('--help');assert.equal(help.status,0,help.stderr);
    assert.match(help.stdout,/--diagnostics/);

    await f.legacy('modules/broken','broken','unknown');
    await f.write('templates/node/.template.json',{files:[{file:'package.json',postProcess:'unknown()'}]});
    const before=await snapshot(f.root),report=await f.json();
    assert.ok(report.summary.errors>0);assert.ok(report.summary.warnings>0);
    const result=await f.run();assert.equal(result.status,0,result.stderr);
    assert.match(result.stdout,/Run with --diagnostics to see the issues and suggested actions\./);
    assert.match(result.stdout,/Run with --full for the complete migration report\./);
    assert.doesNotMatch(result.stdout,/\[unknown-legacy-template\]|\[unsupported-post-processor\]/);
    const focused=await f.run('--diagnostics');assert.equal(focused.status,0,focused.stderr);
    assert.match(focused.stdout,/Migration diagnostics:/);
    assert.ok(focused.stdout.includes('Diagnostics: '+report.summary.errors+' error(s), '+report.summary.warnings+' warning(s)'));
    assert.match(focused.stdout,/Action: Check the template registrations and the module template names\./);
    assert.match(focused.stdout,/Action: Review the legacy template behaviour/);
    assert.doesNotMatch(focused.stdout,/Module descriptors|Modules:|Legacy templates:|Legacy script declarations:|modules\/healthy|Run with --diagnostics|Run with --full/);
    const full=await f.run('--full');assert.equal(full.status,0,full.stderr);
    assert.match(full.stdout,/Modules:/);assert.match(full.stdout,/modules\/healthy/);
    assert.doesNotMatch(full.stdout,/Run with --diagnostics|Run with --full/);
    const findings=report.diagnostics.map(d=>'  '+d.severity.toUpperCase()+' ['+d.code+'] '+d.path+': '+d.message);
    assert.deepEqual(focused.stdout.split('\n').filter(l=>/^  (ERROR|WARNING) \[/.test(l)),findings);
    assert.deepEqual(full.stdout.split('\n').filter(l=>/^  (ERROR|WARNING) \[/.test(l)),findings);
    assert.equal(focused.stdout.split('\n').filter(l=>l.startsWith('    Action:')).length,findings.length);
    assert.equal(full.stdout.split('Diagnostics:\n').at(-1),focused.stdout.split('\n\n').at(-1));
    assert.equal((await f.run('--diagnostics','--full')).stdout,full.stdout);
    assert.deepEqual(await f.json('--diagnostics'),report);
    assert.deepEqual(await f.json('--diagnostics','--full'),report);
    assert.deepEqual(await snapshot(f.root),before);
});

test('warnings alone advertise diagnostics and do not change the inspection exit code',async t=>{
    const f=await fixture(t);await f.start();await f.legacy('a');
    await f.write('a/package.json',{dependencies:{xlsx:'https://example.org/xlsx.tgz'}});
    const s=await f.json();assert.equal(s.summary.errors,0);assert.equal(s.summary.warnings,1);
    const summary=await f.run();assert.equal(summary.status,0,summary.stderr);assert.match(summary.stdout,/Run with --diagnostics/);
    const focused=await f.run('--diagnostics');assert.equal(focused.status,0,focused.stderr);
    assert.match(focused.stdout,/WARNING \[package-manager-incompatibility\] a\/package.json: dependencies\.xlsx/);
    assert.match(focused.stdout,/Action: Review the dependency source\. Prefer a registry version/);
});

test('all module states can coexist; counts distinguish presence from validity and are recalculated after removal',async t=>{
    const f=await fixture(t);await f.start();await f.startNew();
    await f.legacy('a');await f.current('a');
    await f.legacy('b');await f.current('c');
    await f.legacy('d');await f.current('d','renamed');
    await f.legacy('e');await f.write('e/module.laoban.yaml','bad: [');
    await f.write('f/package.details.json','{broken');await f.current('f');
    const s=await f.json();
    assert.equal(s.status,'in-progress');assert.equal(s.readiness.state,'blocked');assert.equal(s.project.state,'both');
    assert.deepEqual(states(s),{a:'both',b:'legacy-only',c:'new-only',d:'conflict',e:'invalid',f:'invalid'});
    assert.deepEqual(s.summary.modules,{legacy:5,current:5,both:1,legacyOnly:1,newOnly:1,invalid:2,conflict:1});
    assert.ok(codes(s).includes('module-identity-conflict'));assert.ok(codes(s).includes('invalid-document'));
    await rm(join(f.root,'a/package.details.json'));await rm(join(f.root,'f/package.details.json'));
    const revised=await f.json();assert.equal(states(revised).a,'new-only');assert.equal(states(revised).f,'new-only');
});

test('new-only is not claimed as a completed historical migration; configurable catalogue and version',async t=>{
    const f=await fixture(t);await f.write('.laoban/laoban.yaml',{name:'example',templates:'templates2'});
    await f.write('.laoban/templates2/base/template.yaml',{language:'typescript',files:['README.md']});
    await f.write('.laoban/templates2/base/README.md','base');
    await f.write('a/module.laoban.yaml',{name:'a',template:'base'});
    await f.write('.laoban/version.yaml',{version:'2.0.0',alpha:0,beta:0,rc:0});
    const s=await f.json();
    assert.equal(s.status,'new-only');assert.equal(s.readiness.state,'not-applicable');assert.equal(s.legacyCleanup,'not-detected');assert.equal(s.project.state,'new-only');assert.equal(s.version.state,'new-only');
    assert.equal(s.templates.currentComplete,true);assert.equal(s.templates.current[0].path,'.laoban/templates2/base/template.yaml');
    assert.equal(s.templates.current[0].state,'valid');assert.equal(s.summary.errors,0);
    await rm(join(f.root,'.laoban/templates2/base/README.md'));
    const missing=await f.json();assert.ok(codes(missing).includes('missing-current-template-source'));assert.equal(missing.templates.current[0].state,'invalid');
});

test('missing root, invalid roots, invalid versions and version conflicts are visible',async t=>{
    const f=await fixture(t);await f.start();await f.current('a');
    let s=await f.json();assert.equal(s.status,'partial');assert.ok(codes(s).includes('missing-current-root'));
    await f.write('.laoban/laoban.yaml','[1,2]');await f.write('version.txt','garbage');
    await f.write('.laoban/version.yaml',{version:'1.2.3',alpha:-1,beta:0,rc:0});
    s=await f.json();assert.equal(s.project.state,'invalid');assert.equal(s.version.state,'invalid');
    assert.equal(s.summary.errors>=3,true);
    await f.startNew();await f.write('version.txt','1.0.0');await f.write('.laoban/version.yaml',{version:'2.0.0',alpha:0,beta:0,rc:0});
    s=await f.json();assert.equal(s.version.state,'conflict');assert.ok(codes(s).includes('version-difference'));
    await rm(join(f.root,'laoban.json'));await f.legacy('b');
    s=await f.json();assert.equal(s.status,'partial');assert.ok(codes(s).includes('missing-legacy-root'));
});

test('parent traversal, local inherited registrations, duplicates, missing sources and unsupported constructs',async t=>{
    const f=await fixture(t);
    await f.write('laoban.json',{parents:['parents/base.json','missing.json','@laoban@/core.json','https://example.invalid/old.json'],templates:{bad:'templates/bad'},scripts:{local:{}}});
    await f.write('parents/base.json',{parents:['../laoban.json'],templates:{node:'../templates/node'},scripts:{inherited:{}}});
    await f.write('templates/node/.template.json',{files:[{file:'.env'},{file:'.npmrc'},{file:'package.json',templated:'weird',postProcess:'other()'},{file:'../outside'},{file:2}]});
    await f.write('templates/node/package.json','{}');
    await f.legacy('a','same');await f.legacy('b','same');await f.legacy('c','c','unregistered');
    const s=await f.json();
    for(const code of ['legacy-parent-cycle','missing-legacy-parent','unresolved-legacy-parent','missing-legacy-template','missing-template-source','unsupported-templating','unsupported-post-processor','unresolved-template-source','invalid-legacy-template','duplicate-legacy-module','unresolved-module-template'])assert.ok(codes(s).includes(code),code);
    assert.equal(s.templates.legacy.find(x=>x.name==='node').state,'invalid');
    assert.deepEqual(s.legacyScripts.map(x=>x.name),['inherited','local']);
    assert.deepEqual(s.diagnostics.filter(x=>x.code==='missing-template-source').map(x=>x.path),['templates/node/.env','templates/node/.npmrc']);
    await f.write('templates/node/.env','SECRET-DO-NOT-PRINT');await f.write('templates/node/.npmrc','SECRET-DO-NOT-PRINT');
    const after=await f.run('--json');assert.doesNotMatch(after.stdout,/SECRET-DO-NOT-PRINT/);assert.ok(!codes(JSON.parse(after.stdout)).includes('missing-template-source'));
});

test('scan excludes nested V1/V2 projects, nested Git, registered template trees and generated folders',async t=>{
    const f=await fixture(t);await f.start();await f.legacy('actual');
    for(const dir of ['nested-v1','nested-v2','nested-git','node_modules/dependency','dist/generated','templates/node/fixture'])await f.legacy(dir);
    await f.write('nested-v1/laoban.json',{});await f.write('nested-v2/.laoban/laoban.yaml',{});await f.write('nested-git/.git','gitdir: elsewhere');
    const s=await f.json();assert.deepEqual(states(s),{actual:'legacy-only'});
    const nested=await f.json('--directory',join(f.root,'nested-v1'));assert.equal(nested.root.replace(/\\/g,'/'),join(f.root,'nested-v1').replace(/\\/g,'/'));
    assert.deepEqual(states(nested),{'.':'legacy-only'});
});

test('legacy and current nonordinary descriptors are reported without following links',async t=>{
    const f=await fixture(t);await f.start();await f.startNew();await f.legacy('a');
    await mkdir(join(f.root,'a/module.laoban.yaml'));await mkdir(join(f.root,'b/package.details.json'),{recursive:true});
    const s=await f.json();assert.deepEqual(states(s),{a:'invalid',b:'invalid'});
    assert.equal(s.diagnostics.filter(d=>d.code==='not-ordinary-file').length,2);
    if(process.platform!=='win32'){
        await f.write('outside.json',{name:'secret',template:'node'});await mkdir(join(f.root,'c'));
        await symlink(join(f.root,'outside.json'),join(f.root,'c/package.details.json'));
        const linked=await f.json();assert.equal(states(linked).c,'invalid');assert.equal(linked.modules.find(m=>m.directory==='c').legacy.name,undefined);
    }
});

test('no project gives a command error rather than a fabricated success',async t=>{
    const f=await fixture(t);await f.startNew();
    const unrelated=join(f.root,'unrelated');await mkdir(unrelated);
    // Discovery normally walks up to the nearest marker, including an incomplete
    // one in a machine's home directory. An independent Git boundary stops it.
    assert.equal((await f.json('--directory',unrelated)).root.replace(/\\/g,'/'),f.root.replace(/\\/g,'/'));
    await mkdir(join(unrelated,'.git'));
    const result=await f.run('--directory',unrelated,'--json');
    assert.notEqual(result.status,0);assert.match(result.stderr,/No Laoban 1 or Laoban 2 project/);assert.equal(result.stdout,'');
});

test('invalid V2 catalogue retains known template registrations and reports validation failure',async t=>{
    const f=await fixture(t);await f.start();await f.write('.laoban/laoban.yaml',{templates:{one:'templates2/one/template.yaml',two:'templates2/two/template.yaml'}});
    await f.write('.laoban/templates2/one/template.yaml',{language:'typescript',files:[{file:'a',parse:'not-registered'}]});
    await f.write('.laoban/templates2/one/a','{}');
    await f.write('a/module.laoban.yaml',{name:'a',template:'one'});
    const s=await f.json();
    assert.equal(s.templates.currentComplete,false);
    assert.deepEqual(s.templates.current.map(({name,state})=>[name,state]),[['one','unresolved'],['two','invalid']]);
    assert.deepEqual(s.summary.templates,{legacy:1,current:2});
    assert.ok(codes(s).includes('missing-current-template'));assert.ok(codes(s).includes('current-workspace-validation'));
    assert.match((await f.run()).stdout,/inventory is incomplete/);
});

test('resolved inherited V2 template catalogue and module override are included',async t=>{
    const f=await fixture(t);await f.write('.laoban/laoban.yaml',{parents:['parent.yaml']});
    await f.write('.laoban/parent.yaml',{templates:'templates2'});
    await f.write('.laoban/templates2/base/template.yaml',{language:'typescript'});
    await f.write('alternative/other/template.yaml',{language:'typescript'});
    await f.write('a/module.laoban.yaml',{name:'a',template:'base'});
    await f.write('b/module.laoban.yaml',{name:'b',template:'other',templates:'alternative'});
    const s=await f.json();
    assert.equal(s.templates.currentComplete,true);
    assert.deepEqual(s.templates.current.map(x=>x.name),['alternative/other','base']);
    assert.equal(s.summary.errors,0);
});

test('a genuinely unknown local template and invalid module link shapes are diagnosed independently',async t=>{
    const f=await fixture(t);await f.start();
    await f.legacy('a','a','unknown');
    await f.write('b/package.details.json',{name:'b',template:'node',links:'not-an-array',packageJson:[]});
    await f.write('c/package.details.json',{name:'c',template:'node',guards:false});
    const s=await f.json();assert.deepEqual(states(s),{a:'legacy-only',b:'invalid',c:'invalid'});
    assert.ok(codes(s).includes('unknown-legacy-template'));
    assert.equal(s.diagnostics.filter(d=>d.code==='invalid-legacy-module').length,3);
});

test('injected file access reports a read failure and continues scanning other modules',async t=>{
    const f=await fixture(t);await f.start();await f.legacy('a');await f.legacy('b');
    const {createRequire}=await import('node:module');const require=createRequire(import.meta.url);
    const {localFileAccess}=require('@laoban/filesystem-local');
    const configFiles={...localFileAccess,readBytes:async path=>{
        if(path===join(f.root,'a/package.details.json'))throw Error('simulated read failure');
        return localFileAccess.readBytes(path);
    }};
    const result=await runCli(f.root,['admin','migration','status','--json'],{configFiles});
    assert.equal(result.status,0,result.stderr);const s=JSON.parse(result.stdout);
    assert.deepEqual(states(s),{a:'invalid',b:'legacy-only'});
    assert.ok(s.diagnostics.some(d=>d.path==='a/package.details.json'&&d.message.includes('simulated read failure')));
});

test('migration uses the composition root structured format registry for legacy and current documents',async t=>{
    const f=await fixture(t);await f.write('laoban.json','OLD:{}');await f.write('a/package.details.json','OLD:{"name":"a","template":"node"}');
    await f.write('.laoban/laoban.yaml','NEW:{}');await f.write('a/module.laoban.yaml','NEW:{"name":"a","language":"typescript"}');
    const {createRequire}=await import('node:module');const require=createRequire(import.meta.url);
    const {standardFileFormats}=require('@laoban/config-discovery');const {value,errors}=require('@laoban/errors');
    const calls=[];
    const formats=new Map([...standardFileFormats(require('@laoban/yaml-format').yamlFileFormat)].map(([name,format])=>[name,{...format,parse:(path,bytes)=>{
        calls.push([name,path]);const prefix=name==='json'?'OLD:':'NEW:',text=Buffer.from(bytes).toString();
        return text.startsWith(prefix)?value(JSON.parse(text.slice(prefix.length))):errors('wrong prefix');
    }}]));
    const result=await runCli(f.root,['admin','migration','status','--json'],{},formats);
    assert.equal(result.status,0,result.stderr);const s=JSON.parse(result.stdout);assert.equal(states(s).a,'both');
    for(const [codec,path] of [['json','laoban.json'],['json','a/package.details.json'],['yaml','.laoban/laoban.yaml'],['yaml','a/module.laoban.yaml']])
        assert.ok(calls.some(([c,p])=>c===codec&&p.endsWith(join(...path.split('/')))),path);
});

test('orphaned conventional templates are visible when project configuration is absent or corrupt',async t=>{
    const f=await fixture(t);await f.write('.laoban/templates2/one/template.yaml',{language:'typescript'});
    await f.write('templates/node/.template.json',{files:[]});
    const s=await f.json();
    assert.equal(s.status,'partial');assert.deepEqual(s.summary.templates,{legacy:1,current:1});
    assert.ok(codes(s).includes('unregistered-legacy-template'));assert.ok(codes(s).includes('unregistered-current-template'));
    assert.ok(codes(s).includes('missing-legacy-root'));assert.ok(codes(s).includes('missing-current-root'));
    assert.equal(s.templates.currentComplete,false);
});

test('clipboard copies the exact selected migration report once, including JSON and full diagnostics',async t=>{
    const f=await fixture(t);await f.start();await f.legacy('modules/a','a','unknown');
    const calls=[],copyToClipboard=async text=>{calls.push(text);};
    for(const options of [[],['--diagnostics'],['--full'],['--json'],['--full','--json'],['--diagnostics','--json']]){
        const plain=await f.run(...options);
        assert.equal(plain.status,0,plain.stderr);
        const count=calls.length;
        const clipped=await runCli(f.root,['admin','migration','status',...options,'--clip'],{copyToClipboard});
        assert.equal(clipped.status,0,clipped.stderr);assert.equal(clipped.stdout,plain.stdout);
        assert.equal(calls.length,count+1);assert.equal(calls.at(-1),plain.stdout);
    }
    await runCli(f.root,['admin','migration','status'],{copyToClipboard});
    assert.equal(calls.length,6);
});

test('clipboard failure, missing clipboard service and discovery failure do not claim a successful copy',async t=>{
    const f=await fixture(t);await f.start();
    const args=['admin','migration','status','--full','--clip'];
    const plain=await f.run('--full');assert.equal(plain.status,0,plain.stderr);
    const unavailable=await runCli(f.root,args,{copyToClipboard:undefined});
    assert.notEqual(unavailable.status,0);assert.match(unavailable.stderr,/Clipboard output is unavailable/);assert.equal(unavailable.stdout,plain.stdout);
    let calls=0;
    const failing=await runCli(f.root,args,{copyToClipboard:async()=>{calls++;throw Error('simulated clipboard failure');}});
    assert.notEqual(failing.status,0);assert.match(failing.stderr,/Copy stdout to clipboard.*simulated clipboard failure/);assert.equal(failing.stdout,plain.stdout);assert.equal(calls,1);
    const missing=await runCli(f.root,[...args,'-d',join(f.root,'missing')],{copyToClipboard:async()=>{calls++;}});
    assert.notEqual(missing.status,0);assert.equal(missing.stdout,'');assert.equal(calls,1);
});

test('the actual legacy common snapshot resolves all five configuration parents and shared packageJson inputs',async t=>{
    const f=await fixture(t);
    const parents=['core','javascript','typescript','typescript.publish','react'].map(name=>'@laoban@/laoban.json/'+name+'.laoban.json');
    await f.write('laoban.json',{parents,templates:{node:'templates/node',react:'templates/react',typescript:'templates/typescript'},scripts:{custom:{}}});
    for(const name of ['node','react','typescript']){
        await f.write('templates/'+name+'/.template.json',{files:[{file:'package.json',postProcess:'packageJson(@laoban@/templates/javascript/package.json)'}]});
        await f.write('templates/'+name+'/package.json','{}');
    }
    await f.legacy('a','a','react');await f.legacy('b','b','typescript');await f.legacy('c','c','typescript_react');
    const s=await f.json();
    assert.equal(s.summary.errors,0,JSON.stringify(s.diagnostics));
    assert.deepEqual(s.legacyParents.map(p=>[p.reference,p.state]),parents.map(p=>[p,'bundled']));
    assert.deepEqual(s.templates.legacy.map(t=>[t.name,t.state]),[['javascript','valid'],['node','valid'],['react','valid'],['typescript','valid'],['typescript_react','valid']]);
    assert.equal(s.templates.legacy.find(t=>t.name==='typescript').path,'templates/typescript/.template.json');
    assert.equal(s.templates.legacy.find(t=>t.name==='javascript').path,'@laoban@/templates/javascript/.template.json');
    assert.ok(s.legacyScripts.some(x=>x.name==='clean'&&x.from==='@laoban@/laoban.json/core.laoban.json'));
    assert.ok(s.legacyScripts.some(x=>x.name==='custom'&&x.from==='laoban.json'));
    for(const name of ['node','react','typescript'])assert.ok(s.legacyTemplateReferences.some(r=>r.from==='templates/'+name+'/.template.json'&&r.kind==='post-processor'&&r.state==='bundled'));
    assert.ok(s.legacyTemplateReferences.some(r=>r.kind==='parent'&&r.reference==='@laoban@/templates/typescript_405'&&r.state==='bundled'));
    assert.ok(s.legacyTemplateReferences.some(r=>r.kind==='source'&&r.reference==='@laoban@/templates/typescript/.npmrc'&&r.state==='bundled'));
    assert.ok(!codes(s).includes('unresolved-legacy-parent'));assert.ok(!codes(s).includes('unresolved-post-processor-input'));
    assert.ok(!codes(s).includes('unsupported-post-processor'),'bundled checkEnv is intentionally retired');
    const full=await f.run('--full');assert.match(full.stdout,/typescript\.publish\.laoban\.json \[bundled\]/);assert.doesNotMatch(full.stdout,/_authToken/);
});

test('injected bundle resolves relative parents and prefixes, rejects missing, invalid and escaping aliases without filesystem fallback',async t=>{
    const f=await fixture(t);await f.write('laoban.json',{parents:['@laoban@/configs/main.json','@laoban@/missing.json','@laoban@/../local.json','@laoban@/broken.json'],templates:{custom:'@laoban@/templates/child'}});
    await f.write('local.json',{scripts:{mustNotRead:{}}});await f.write('missing.json',{scripts:{mustNotRead:{}}});await f.legacy('a','a','custom');
    const resources=new Map(Object.entries({
        'configs/main.json':JSON.stringify({parents:['../base.json','../../local.json'],scripts:{main:{}}}),
        'base.json':JSON.stringify({scripts:{base:{}}}),
        'broken.json':'{broken',
        'templates/child/.template.json':JSON.stringify({parent:'../base',defaultSrcPrefix:'../shared',files:{'file.txt':{},'package.json':{postProcess:'packageJson(@laoban@/absent.json)'}}}),
        'templates/base/.template.json':JSON.stringify({files:{'directory':{directory:{}}}}),
        'templates/shared/file.txt':'content',
        'templates/shared/package.json':'{}'
    }));
    const result=await runCli(f.root,['admin','migration','status','--json'],{legacyResources:resources});
    assert.equal(result.status,0,result.stderr);const s=JSON.parse(result.stdout);
    const refs=Object.fromEntries(s.legacyParents.map(p=>[p.reference,p.state]));
    assert.equal(refs['@laoban@/configs/main.json'],'bundled');assert.equal(refs['../base.json'],'bundled');
    assert.equal(refs['@laoban@/missing.json'],'missing');assert.equal(refs['@laoban@/broken.json'],'invalid');
    assert.equal(refs['@laoban@/../local.json'],'unresolved');assert.equal(refs['../../local.json'],'unresolved');
    assert.ok(!s.legacyScripts.some(x=>x.name==='mustNotRead'));
    assert.ok(s.legacyTemplateReferences.some(r=>r.kind==='source'&&r.reference==='../shared/file.txt'&&r.state==='bundled'));
    assert.ok(s.legacyTemplateReferences.some(r=>r.kind==='post-processor'&&r.state==='missing'));
    assert.ok(codes(s).includes('unresolved-post-processor-input'));
});

test('bundled template parent cycles and absent sources are diagnosed without preventing other templates',async t=>{
    const f=await fixture(t);await f.write('laoban.json',{templates:{cycle:'@laoban@/templates/a',good:'@laoban@/templates/good',bad:'@laoban@/templates/bad'}});
    const resources=new Map(Object.entries({
        'templates/a/.template.json':JSON.stringify({parent:'../b',files:{}}),
        'templates/b/.template.json':JSON.stringify({parent:'../a',files:{}}),
        'templates/good/.template.json':JSON.stringify({files:{'package.json':{postProcess:'packageJson()'}}}),
        'templates/good/package.json':'{}',
        'templates/bad/.template.json':JSON.stringify({files:{'missing.txt':{}}})
    }));
    const result=await runCli(f.root,['admin','migration','status','--json'],{legacyResources:resources});
    assert.equal(result.status,0,result.stderr);const s=JSON.parse(result.stdout);
    assert.deepEqual(s.templates.legacy.map(t=>[t.name,t.state]),[['bad','invalid'],['cycle','invalid'],['good','valid']]);
    assert.ok(codes(s).includes('legacy-template-parent-cycle'));assert.ok(codes(s).includes('missing-template-source'));
    assert.ok(!codes(s).includes('unsupported-post-processor'));
});
