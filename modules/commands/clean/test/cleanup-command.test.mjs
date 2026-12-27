import {createRequire} from 'node:module';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,lstat,rm,realpath,symlink} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,dirname,relative,sep,isAbsolute} from 'node:path';
const require=createRequire(import.meta.url);
import {runCli} from '../test-support/cli-fixture.mjs';
const {registerCommands}=require('../test-support/commands.cjs');
const {planOperationalCleanup,planRetainedCleanup,planEmptyCleanup,applyCleanup}=require('../src/cleanup-command');
const {findEmptyDirectories,noFilter,gitFilter,emptyRules}=require('@laoban/directory-walker');
const {nativeFileAccess}=require('@laoban/node-execution');
const {readLocalTextFile,readLocalBinaryFile,replaceLocalTextFile,inspectLocalPath,readLocalDirectoryEntries,localFileAccess}=require('@laoban/filesystem-local');
const {memoryCli,memoryCommand,invokeMemoryAction}=require('@laoban/cli-transport');
const access={...nativeFileAccess(require('@laoban/filesystem-local').nativePathOperations,inspectLocalPath,readLocalDirectoryEntries),readText:readLocalTextFile,readBytes:readLocalBinaryFile,replaceText:replaceLocalTextFile};
const portable=(root,p)=>relative(root,p).split(sep).join('/');
const entry=(name,kind='directory')=>({name,kind});
const exists=async p=>{try{await lstat(p);return true;}catch(e){if(e.code==='ENOENT')return false;throw e;}};
async function setup(t){
    const sandbox=await realpath(await mkdtemp(join(tmpdir(),'laoban-clean-')));
    t.after(()=>rm(sandbox,{recursive:true,force:true}));
    const root=join(sandbox,'project');await mkdir(root);
    const at=p=>join(root,p);
    const dir=p=>mkdir(at(p),{recursive:true});
    const write=async(p,content='fixture')=>{await mkdir(dirname(at(p)),{recursive:true});await writeFile(at(p),content);};
    const forbidden=async()=>{throw Error('Must not load authored configuration');};
    // The fixture models a complete filesystem tree. Do not discover a real
    // ancestor workspace (notably the home .laoban used by environment workers).
    const inside=p=>{const rel=relative(root,p);return !isAbsolute(rel)&&rel!=='..'&&!rel.startsWith('..'+sep);};
    const configFiles={...localFileAccess,inspect:async p=>inside(p)?localFileAccess.inspect(p):undefined};
    const run=(...args)=>runCli(root,args,{configFiles,loadProject:forbidden,loadWorkspace:forbidden});
    return {sandbox,root,at,dir,write,run};
}
const ok=r=>assert.equal(r.code,0,r.stderr);
const resultValue=r=>{assert.ok('value' in r,r.errors?.join('\n'));return r.value;};

// Port of the operational portion of Haskell CliSpec.testEverydayCommands.
test('clean preflights, previews, removes only reserved state, ignores .log file rules and preserves pruned branches',async t=>{
    const {at,dir,write,run}=await setup(t);
    await write('.laoban/laoban.yaml','broken YAML: [');
    for(const n of ['sessions','status','profile','results','quality','workers'])await write('.laoban/'+n+'/retained-or-removed',n);
    await write('.laoban/status/by-module/modules/alpha.jsonl');await write('.laoban/profile/by-module/modules/alpha.jsonl');
    for(const n of ['config.yaml','metrics.yaml','.history.lock'])await write('.laoban/'+n,n);
    for(const n of ['.log','modules/alpha/.log','modules/beta/.log','ignored/.log','.git/.log','child/.log','checkout/.log'])await write(n);
    await write('child/.laoban/laoban.yaml');await write('checkout/.git','gitdir: somewhere');
    await write('.gitignore','.log\nignored/\n');
    await write('modules/alpha/dist/index.js');await dir('modules/alpha/.log-dir');
    const preview=await run('clean','--full','--directory',at('modules/alpha'),'--dry-run');ok(preview);
    assert.deepEqual(preview.stdout.trim().split('\n'),['.log','modules/alpha/.log','modules/beta/.log',
        '.laoban/sessions/retained-or-removed','.laoban/sessions','.laoban/profile/by-module/modules/alpha.jsonl','.laoban/profile/by-module/modules','.laoban/profile/by-module','.laoban/profile/retained-or-removed','.laoban/profile','.laoban/status/by-module/modules/alpha.jsonl','.laoban/status/by-module/modules','.laoban/status/by-module','.laoban/status/retained-or-removed','.laoban/status','.laoban/results/retained-or-removed','.laoban/results']);
    for(const flag of ['-d','--dryRun']){const r=await run('clean','--full',flag);ok(r);assert.equal(r.stdout,preview.stdout);}
    assert.equal(await exists(at('modules/alpha/.log')),true);
    const cleaned=await run('clean','--full');ok(cleaned);assert.equal(cleaned.stdout,'');
    for(const path of preview.stdout.trim().split('\n'))assert.equal(await exists(at(path)),false,path);
    for(const path of ['ignored/.log','.git/.log','child/.log','checkout/.log','modules/alpha/dist/index.js','modules/alpha/.log-dir',
        '.laoban/config.yaml','.laoban/metrics.yaml','.laoban/laoban.yaml','.laoban/.history.lock','.laoban/quality/retained-or-removed','.laoban/workers/retained-or-removed'])
        assert.equal(await exists(at(path)),true,path);
    ok(await run('clean','--full')); // idempotent
    await write('modules/alpha/.log','keep on failure');await write('.laoban/sessions','not a directory');
    for(const args of [[],['--dry-run']]){
        const invalid=await run('clean','--full',...args);assert.notEqual(invalid.code,0);assert.match(invalid.stderr,/non-directory operational history/);
        assert.equal(await readFile(at('modules/alpha/.log'),'utf8'),'keep on failure');
    }
});
test('clean requires a workspace, uses nearest marker, accepts missing YAML and never creates history',async t=>{
    const {sandbox,at,dir,write,run}=await setup(t);
    // Reproduce a worker-enabled home above the fixture, without ever
    // inspecting or cleaning the developer's actual home directory.
    await mkdir(join(sandbox,'.laoban','worker-communication'),{recursive:true});
    const sentinel=join(sandbox,'.log');await writeFile(sentinel,'outside fixture');
    const missing=await run('clean');assert.notEqual(missing.code,0);
    assert.match(missing.stderr,/No \.laoban directory found/);
    assert.equal(await readFile(sentinel,'utf8'),'outside fixture');
    await dir('.laoban');await dir('nested/.laoban');await write('.log');await write('nested/.log');
    ok(await run('clean','--full','--directory',at('nested')));
    assert.equal(await exists(at('nested/.log')),false);assert.equal(await exists(at('.log')),true);
    assert.equal(await exists(at('nested/.laoban/status')),false);
    assert.notEqual((await run('clean','--directory',at('missing'))).code,0);
});
test('operational cleanup rejects linked state paths and unlinks links within valid state without touching targets',async t=>{
    const {root,at,dir,write,run}=await setup(t);
    await dir('.laoban');await write('outside/keep');await write('.log');
    // A junction is usable without Windows developer mode; POSIX resolves it as a symlink.
    await symlink(at('outside'),at('.laoban/sessions'),'junction');
    const invalid=await run('clean');assert.notEqual(invalid.code,0);
    assert.equal(await exists(at('.log')),true);assert.equal(await exists(at('outside/keep')),true);
    await rm(at('.laoban/sessions'));await dir('.laoban/sessions');
    await symlink(at('outside'),at('.laoban/sessions/linked'),'junction');
    const plan=resultValue(await planOperationalCleanup(access,root));
    assert.ok(plan.some(([p,k])=>portable(root,p)==='.laoban/sessions/linked'&&k==='symlink'));
    assert.ok(!plan.some(([p])=>p.endsWith('keep')));
    ok(await run('clean','--full'));assert.equal(await exists(at('outside/keep')),true);
});
test('non-file .gitignore is not read, Haskell pure highest-removable-ancestor plan and visible link/other retain parent',async()=>{
    for(const kind of ['directory','symlink']){
        const read=async path=>{if(path==='')return [entry('.gitignore',kind),entry('stale')];if(path==='stale')return [];throw Error('Unexpected visit '+path);};
        assert.deepEqual(await findEmptyDirectories(read,gitFilter(async()=>{throw Error('Unexpected read');}),emptyRules),['stale']);
    }
    const tree={
        '':[entry('.git'),entry('.hidden'),entry('empty'),entry('stale'),entry('live'),entry('nested-repo'),entry('link-parent'),entry('alias-parent'),entry('workspace')],
        empty:[],stale:[entry('.gitignore','file'),entry('old')],'stale/old':[entry('.stack-work')],
        live:[entry('Main.hs','file'),entry('stale')],'live/stale':[entry('.cache')],
        'nested-repo':[entry('.git','file'),entry('unvisited')],'link-parent':[entry('visible-link','symlink')],
        'alias-parent':[entry('visible-alias','other')],workspace:[entry('.laoban'),entry('unvisited')]
    };
    assert.deepEqual(await findEmptyDirectories(async p=>{assert.ok(p in tree,p);return tree[p];},noFilter,null),['empty','stale','live/stale']);
    assert.deepEqual(await findEmptyDirectories(async()=>[],noFilter,null),[]);
    assert.ok('value' in await applyCleanup({remove:async()=>{throw Error('unexpected removal');}},'/root',[['/root/stale','directory']],true));
});
test('Haskell injected clean-empty command uses memory CLI, output sink and recording deleter',async()=>{
    const root=join(tmpdir(),'imaginary'),at=p=>join(root,p);
    const tree=new Map([[root,[entry('.gitignore','file'),entry('ignored'),entry('stale')]], [at('ignored'),[]],[at('stale'),[]]]);
    const removed=[];let stdout='';
    const cleanup={paths:require('@laoban/filesystem-local').nativePathOperations,inspect:async p=>tree.has(p)?'directory':undefined,list:async p=>{assert.ok(tree.has(p),p);return tree.get(p);},
        readText:async p=>{assert.equal(p,at('.gitignore'));return 'ignored/\n';},remove:async(p,k)=>removed.push([p,k])};
    const cli=memoryCommand('laoban');
    registerCommands(memoryCli,cli,{cwd:()=>root,cleanup,configFiles:{inspect:cleanup.inspect,paths:require('@laoban/filesystem-local').nativePathOperations,canonicalPath:async p=>p,pathIdentity:p=>p},output:s=>stdout+=s,error:()=>{}});
    const cmd=cli.children.find(c=>c.name==='admin').children.find(c=>c.name==='clean-empty');
    await invokeMemoryAction(cmd,[],{all:true});
    assert.equal(stdout,['Cleanup root: '+root,'Including ignored directories','Dry run: would remove','ignored','stale',
        '2 directories selected. Use --all --nuke to delete them.',''].join('\n'));
    assert.deepEqual(removed,[]);await invokeMemoryAction(cmd,[],{nuke:true});assert.deepEqual(removed,[[at('stale'),'directory']]);
});
test('Haskell ignored directory contract: pruned descendants retain parents; --all still preserves visible ignored files',async t=>{
    const {root,at,dir,write,run}=await setup(t);
    await write('.gitignore','ignored/\nparent/skipped/\nparent-file/keep.txt\n');
    for(const p of ['empty','ignored','parent/skipped','parent/removable'])await dir(p);
    await write('parent-file/keep.txt','ignored but real');
    const plan=async all=>resultValue(await planEmptyCleanup(access,root,all)).directories.map(p=>portable(root,p));
    assert.deepEqual(await plan(false),['empty','parent/removable']);
    assert.deepEqual(await plan(true),['empty','ignored','parent']);
    const preview=await run('admin','clean-empty','--all');ok(preview);assert.match(preview.stdout,/3 directories selected/);
    assert.equal(await exists(at('empty')),true);
    ok(await run('admin','clean-empty','--nuke'));
    for(const p of ['ignored','parent/skipped','parent-file'])assert.equal(await exists(at(p)),true);
    ok(await run('admin','clean-empty','--all','--nuke'));
    for(const p of ['ignored','parent'])assert.equal(await exists(at(p)),false);
    assert.equal(await readFile(at('parent-file/keep.txt'),'utf8'),'ignored but real');
});
test('ignored hidden directory protects its parent unless --all is explicit',async t=>{
    const {root,dir,write}=await setup(t);
    await write('.gitignore','.cache/\n');await dir('parent/.cache');
    assert.deepEqual(resultValue(await planEmptyCleanup(access,root,false)).directories,[]);
    assert.deepEqual(resultValue(await planEmptyCleanup(access,root,true)).directories,[join(root,'parent')]);
});
test('Haskell local cleanup: hidden cache descendants are deleted only on explicit nuke, nested checkout and root hidden entries survive',async t=>{
    const {root,at,dir,write,run}=await setup(t);
    await dir('empty');await write('old/submodule/.stack-work/cache');await write('live/Main.hs');await dir('live/unused');
    await write('nested-repo/.git');await write('.hidden/keep.txt');await write('.git/config');await write('nested-project/.laoban/laoban.yaml');
    const plan=resultValue(await planEmptyCleanup(access,root,true));
    assert.deepEqual(plan.directories.map(p=>portable(root,p)),['empty','live/unused','old']);
    ok(await run('admin','clean-empty','--all'));
    for(const p of plan.directories)assert.equal(await exists(p),true);
    ok(await run('admin','clean-empty','--all','--nuke'));
    for(const p of plan.directories)assert.equal(await exists(p),false);
    for(const p of ['live/Main.hs','nested-repo/.git','.hidden/keep.txt','.git/config','nested-project/.laoban/laoban.yaml'])
        assert.equal(await exists(at(p)),true);
    assert.equal(await exists(root),true);
});
test('hidden nested metadata, special entries and stale paths fail preflight without deleting any candidates',async t=>{
    const {root,at,dir,write,run}=await setup(t);
    await dir('a');await write('z/.hidden/checkout/.git');
    const r=await run('admin','clean-empty','--nuke');assert.notEqual(r.code,0);assert.match(r.stderr,/metadata/);
    assert.equal(await exists(at('a')),true);assert.equal(await exists(at('z/.hidden/checkout/.git')),true);
    await rm(at('z'),{recursive:true});
    const plan=resultValue(await planEmptyCleanup(access,root,false));
    await rm(at('a'),{recursive:true});await write('a');
    assert.match((await applyCleanup(access,root,plan.removals,false)).errors.join(' '),/changed/);
    assert.equal(await exists(at('a')),true);
    const removed=[];const mock={paths:access.paths,inspect:async p=>p===root?'directory':undefined,remove:async p=>removed.push(p)};
    assert.ok('errors' in await applyCleanup(mock,root,[[dirname(root),'directory']],false));assert.deepEqual(removed,[]);
    const special={...access,list:async p=>p===root?[entry('stale')]:[entry('.socket','other')]};
    assert.match((await planEmptyCleanup(special,root,true)).errors.join(' '),/special entry/);
});
test('clean-empty focus matches Haskell contract, help and invalid syntax are parsed without running cleanup',async t=>{
    const {dir,run}=await setup(t);await dir('stale');
    const focused=await run('admin','clean-empty','--debug','--metrics','--profile','--focus','clean');ok(focused);
    for(const text of ['[clean] Scanning','admin.clean-empty: 1','Profile (ms):'])assert.ok(focused.stdout.includes(text),text);
    const excluded=await run('admin','clean-empty','--debug','--metrics','--profile','--focus','files');ok(excluded);
    assert.doesNotMatch(excluded.stdout,/\[clean\]|admin\.clean-empty/);
    for(const args of [['clean','--help'],['admin','clean-empty','--help'],['admin','--help']])ok(await run(...args));
    for(const args of [['clean','--nuke'],['admin','clean-empty','junk'],['admin','clean-empty','--focus','unknown']])assert.notEqual((await run(...args)).code,0);
    assert.equal((await run('admin','clean-empty','--directory','does-not-exist')).code,1);
});

test('clean keeps ten latest sessions and matching status/profile rows; --last and --full',async t=>{
    const {at,write,run}=await setup(t);
    const ids=Array.from({length:12},(_,i)=>'2026-12-25-'+String(995+i).padStart(3,'0')+'-test');
    const observation=(session,i,extra={})=>({schemaVersion:1,session,instance:'module-'+i,invocation:'test',script:'test',step:2,
        directory:'modules/a',finishedAt:'2026-12-25T00:00:'+String(i).padStart(2,'0')+'.000Z',...extra});
    const statuses=ids.map((id,i)=>JSON.stringify({...observation(id,i),succeeded:true,exitCode:0,errors:[],warnings:[]}));
    const profiles=ids.map((id,i)=>JSON.stringify({...observation(id,i),durationNs:1000000000}));
    for(const [i,id] of ids.entries()){
        await write('.laoban/sessions/'+id+'/session.json',JSON.stringify({schema:1,session:id,started:observation(id,i).finishedAt,invocation:{command:'test'}}));
        await write('.laoban/sessions/'+id+'/logs/example.log');
    }
    // Out-of-order rows and CRLF are retained verbatim, not reserialized.
    await write('.laoban/status/by-module/modules/a.jsonl',statuses.slice().reverse().join('\r\n')+'\r\n');
    await write('.laoban/profile/by-module/modules/a.jsonl',profiles.join('\n')+'\n');
    const old=ids[0],newest=ids.at(-1);
    await write('.laoban/status/'+old+'/legacy.jsonl',JSON.stringify({...observation(old,0),instance:'legacy',succeeded:true,exitCode:0,errors:[],warnings:[]})+'\n');
    await write('.laoban/profile/legacy.jsonl',JSON.stringify({...observation(old,0),instance:'legacy',durationNs:100})+'\n');
    await write('.laoban/results/modules/a/test-results.json','latest result');
    await write('modules/a/.log','latest log');
    await write('.laoban/config.yaml','keep config');
    const preview=await run('clean','--dryRun');ok(preview);
    assert.match(preview.stdout,/compact .laoban\/status\/by-module\/modules\/a.jsonl/);
    assert.equal(await exists(at('.laoban/sessions/'+old)),true);
    assert.equal(await readFile(at('.laoban/status/by-module/modules/a.jsonl'),'utf8'),statuses.slice().reverse().join('\r\n')+'\r\n');
    ok(await run('clean'));
    for(const [i,id] of ids.entries())assert.equal(await exists(at('.laoban/sessions/'+id)),i>=2,id);
    assert.equal(await readFile(at('.laoban/status/by-module/modules/a.jsonl'),'utf8'),statuses.slice(2).reverse().join('\r\n')+'\r\n');
    assert.equal(await readFile(at('.laoban/profile/by-module/modules/a.jsonl'),'utf8'),profiles.slice(2).join('\n')+'\n');
    assert.equal(await exists(at('.laoban/status/'+old)),false);
    assert.equal(await exists(at('.laoban/profile/legacy.jsonl')),false);
    assert.equal(await readFile(at('.laoban/results/modules/a/test-results.json'),'utf8'),'latest result');
    assert.equal(await readFile(at('modules/a/.log'),'utf8'),'latest log');
    assert.equal((await run('clean','--dry-run')).stdout,'');
    ok(await run('clean','--last','1'));
    assert.equal(await exists(at('.laoban/sessions/'+newest)),true);
    assert.equal(await readFile(at('.laoban/profile/by-module/modules/a.jsonl'),'utf8'),profiles.at(-1)+'\n');
    ok(await run('clean','--full'));
    for(const path of ['sessions','status','profile','results'])assert.equal(await exists(at('.laoban/'+path)),false);
    assert.equal(await exists(at('modules/a/.log')),false);
    assert.equal(await exists(at('.laoban/config.yaml')),true);
});
test('retention refuses malformed observations, active sessions and ambiguous counts without mutation',async t=>{
    const {at,write,run}=await setup(t);
    const id='2026-12-25-001-test';
    await write('.laoban/sessions/'+id+'/session.json',JSON.stringify({schema:1,session:id,started:'2026-12-25T00:00:00Z',invocation:{}}));
    await write('.laoban/status/by-module/modules/a.jsonl','malformed\n');
    for(const args of [[],['--dry-run'],['--last','0'],['--last','-1'],['--last','1.5'],['--full','--last','1']]){
        const result=await run('clean',...args);assert.notEqual(result.code,0,args.join(' '));
        assert.equal(await exists(at('.laoban/sessions/'+id)),true);
        assert.equal(await readFile(at('.laoban/status/by-module/modules/a.jsonl'),'utf8'),'malformed\n');
    }
    await write('.laoban/sessions/'+id+'/.active','active\n');
    for(const args of [[],['--full'],['--full','--dry-run']]){
        const result=await run('clean',...args);assert.notEqual(result.code,0);assert.match(result.stderr,/session is active/);
    }
    await rm(at('.laoban/sessions/'+id+'/.active'));
    ok(await run('clean','--full')); // recovery from malformed history
});
test('observation-only sessions also participate in the retention window',async t=>{
    const {at,write,run}=await setup(t);
    const old='2026-12-24-001-test',recent='2026-12-25-001-test';
    const row=(session,finishedAt)=>JSON.stringify({schemaVersion:1,session,instance:'a',invocation:'test',script:'test',step:2,directory:'a',finishedAt,durationNs:100});
    const a=row(old,'2026-12-24T00:00:00Z'),b=row(recent,'2026-12-25T00:00:00Z');
    await write('.laoban/profile/by-module/a.jsonl',a+'\n'+b+'\n');
    ok(await run('clean','--last','1'));
    assert.equal(await readFile(at('.laoban/profile/by-module/a.jsonl'),'utf8'),b+'\n');
    assert.equal(await exists(at('.laoban/sessions')),false);
});

test('retention preflights all rewrites before deleting any history',async t=>{
    const {root,at,write}=await setup(t);
    const old='2026-12-24-001-test',recent='2026-12-25-001-test';
    const row=(session,finishedAt)=>JSON.stringify({schemaVersion:1,session,instance:'a',invocation:'test',script:'test',step:2,directory:'a',finishedAt,durationNs:100});
    const a=row(old,'2026-12-24T00:00:00Z'),b=row(recent,'2026-12-25T00:00:00Z');
    await write('.laoban/profile/by-module/a.jsonl',a+'\n'+b+'\n');
    await write('.laoban/sessions/'+old+'/log','old');
    const plan=resultValue(await planRetainedCleanup(access,require('@laoban/session').filesystemSessionData(access),root,1));
    assert.equal(plan.rewrites.length,1);
    assert.ok(plan.removals.length>0);
    await write('.laoban/profile/by-module/a.jsonl',a+'\n'+b+'\nchanged\n');
    const failed=await applyCleanup(access,root,plan.removals,false,plan.rewrites);
    assert.match(failed.errors.join(' '),/History changed/);
    assert.equal(await exists(at('.laoban/sessions/'+old+'/log')),true);
    assert.equal(await readFile(at('.laoban/profile/by-module/a.jsonl'),'utf8'),a+'\n'+b+'\nchanged\n');
});
