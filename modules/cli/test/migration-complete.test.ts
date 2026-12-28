import {test} from 'node:test';
import type {TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,readdir,rm,access,realpath,symlink} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,dirname} from 'node:path';
import {execFileSync} from 'node:child_process';
import {runCli} from '../test-support/cli-fixture';
import {nativeCommandServices} from '../src/commands';
import type {CommandServices} from '../src/commands';

interface Result {root:string;dryRun:boolean;removals:{target:string;kind:string}[];retained:string[];warnings:string[]}
async function fixture(t:TestContext){
    const root=await realpath(await mkdtemp(join(tmpdir(),'laoban-complete-')));
    t.after(()=>rm(root,{recursive:true,force:true}));
    const put=async(path:string,value:string|object)=>{
        const target=join(root,path);await mkdir(dirname(target),{recursive:true});
        await writeFile(target,typeof value==='string'?value:JSON.stringify(value));
    };
    const read=(path:string)=>readFile(join(root,path),'utf8');
    const run=(args:readonly string[],overrides:Partial<CommandServices>={})=>runCli(root,args,overrides);
    const success=async(args:readonly string[])=>{const r=await run(args);assert.equal(r.status,0,r.stderr+'\n'+r.stdout);return r.stdout;};
    const complete=(...args:string[])=>success(['admin','migration','complete',...args]);
    const absent=(path:string)=>assert.rejects(access(join(root,path)));
    await put('laoban.json',{name:'demo',templates:{node:'templates/node'}});
    await put('version.txt','1.2.3');
    await put('templates/base/.template.json',{files:{'README.md':{}}});
    await put('templates/base/README.md','Legacy inherited readme');
    await put('templates/node/.template.json',{parent:'../base',files:{'package.json':{templated:'${}',postProcess:'packageJson()'}}});
    await put('templates/node/package.json',{name:'${packageDetails.name}',version:'${version}',scripts:{build:'echo build',test:'echo test'}});
    await put('modules/a/package.details.json',{name:'a',template:'node'});
    await put('modules/b/package.details.json',{name:'b',template:'node'});
    await put('package.json',{name:'demo',private:true,workspaces:['modules/*'],scripts:{old:'yarn test',keep:'echo hello'},devDependencies:{laoban:'1.0.0'}});
    await put('yarn.lock','old lock');
    await success(['admin','migration','all','--pnpm-version','11.25.0']);
    await put('pnpm-lock.yaml','lockfileVersion: 9.0\n');
    await put('.log','legacy root log');await put('modules/a/.status','legacy module status');
    await put('modules/b/.profile','legacy module profile');
    return {root,put,read,run,success,complete,absent};
}
async function snapshot(root:string){
    const result:Record<string,string>={};
    async function walk(directory:string){
        for(const e of await readdir(join(root,directory),{withFileTypes:true})){
            const path=directory?directory+'/'+e.name:e.name;
            if(e.isDirectory()){result[path]='directory';await walk(path);}
            else if(e.isFile())result[path]=(await readFile(join(root,path))).toString('base64');
            else result[path]='nonordinary';
        }
    }
    await walk('');return result;
}

test('complete previews converted legacy files and logs; applies exact removals, preserves V2 and unrelated data, repeats safely',async t=>{
    const f=await fixture(t);
    await f.put('templates/node/unreferenced.txt','keep');
    await f.put('templates/other/data.txt','unrelated template data');
    for(const folder of ['.cache','.session','coverage','testcount'])await f.put(folder+'/result.txt','generated');
    await f.put('.yarnrc.yml','secret registry config');
    await f.put('.yarn/releases/yarn.cjs','keep');
    await f.put('package-lock.json','old npm lock');
    await f.put('.laoban/sessions/keep.txt','v2 history');
    await f.put('modules/a/.laoban-unrelated','keep');
    await f.put('nested/.git/config','other repository');
    await f.put('nested/.log','other log');
    await f.put('nested/package.details.json','independent descriptor');
    const git=(...args:string[])=>execFileSync('git',args,{cwd:f.root,encoding:'utf8'});
    git('init','-q');git('add','.');git('-c','user.name=Test','-c','user.email=test@example.invalid','commit','-qm','migrated');
    const head=git('rev-parse','HEAD');
    const before=await snapshot(f.root);
    const preview=JSON.parse(await f.complete('--dry-run','--json')) as Result;
    assert.deepEqual(await snapshot(f.root),before);
    const targets=preview.removals.map(p=>p.target);
    for(const path of ['laoban.json','version.txt','modules/a/package.details.json','modules/b/package.details.json',
        'templates/node/.template.json','templates/node/package.json','templates/base/.template.json','templates/base/README.md',
        'templates/base','yarn.lock','package-lock.json','.log','modules/a/.status','modules/b/.profile'])assert.ok(targets.includes(path),path);
    assert.ok(!targets.includes('templates/node'));
    assert.ok(preview.retained.includes('templates/node/unreferenced.txt'));
    assert.ok(preview.warnings.some(w=>w.includes('old')));assert.ok(preview.warnings.some(w=>w.includes('dependencies')));
    assert.doesNotMatch(JSON.stringify(preview),/secret registry config|legacy root log/);
    for(const dir of ['.cache','.session','coverage','testcount'])assert.ok(preview.removals.some(p=>p.target===dir&&p.kind==='directory'));
    assert.deepEqual(await snapshot(f.root),before);
    const applied=JSON.parse(await f.complete('--json')) as Result;
    assert.deepEqual(applied,{...preview,dryRun:false});
    for(const {target} of applied.removals)await f.absent(target);
    const after=await snapshot(f.root);
    for(const [path,contents] of Object.entries(before).filter(([p])=>!p.startsWith('.git')&&
        !applied.removals.some(r=>r.target===p)&&p!=='')){
        const current=after[path];assert.equal(current,contents,path);
    }
    assert.equal(git('rev-parse','HEAD'),head);assert.match(git('status','--short'),/ D laoban.json/);
    assert.match(await f.success(['admin','migration','status']),/Legacy cleanup: No known legacy artifacts detected/);
    assert.deepEqual((JSON.parse(await f.complete('--json')) as Result).removals,[]);
});

test('completion refuses unconverted, conflicting, missing-lock or invalid development state before any deletion',async t=>{
    const cases:readonly [string,(f:Awaited<ReturnType<typeof fixture>>)=>Promise<unknown>,RegExp][]=[
        ['missing module',f=>rm(join(f.root,'modules/a/module.laoban.yaml')),/Cannot complete migration/],
        ['version conflict',f=>f.put('version.txt','9.9.9'),/Cannot complete migration/],
        ['missing pnpm lock',f=>rm(join(f.root,'pnpm-lock.yaml')),/pnpm install.*pnpm-lock.yaml/],
        ['invalid init',f=>f.put('.laoban/init.yaml','prompt: ${unknown}\n'),/Cannot complete migration/],
        ['log directory',f=>mkdir(join(f.root,'modules/b/.status')),/Expected ordinary cleanup file: modules\/b\/\.status/],
        ['V2 task context still uses legacy file',f=>f.put('.laoban/init.yaml','prompt: Task\ncontext:\n  - type: file\n    path: version.txt\n'),/Cannot complete migration/],
        ['unconverted orphan template',async f=>{await f.put('templates/orphan/.template.json',{files:{'keep.txt':{}}});await f.put('templates/orphan/keep.txt','retain');},/Proposed cleanup leaves legacy/],
        ['protected data under generated dir',f=>f.put('coverage/nested/.git/config','keep'),/Protected project metadata/]
    ];
    for(const [label,change,pattern] of cases)await t.test(label,async t=>{
        const f=await fixture(t);await change(f);
        const before=await snapshot(f.root);
        for(const flags of [[],['--dry-run']]){
            const r=await f.run(['admin','migration','complete',...flags]);
            assert.notEqual(r.status,0);assert.match(r.stderr,pattern);assert.deepEqual(await snapshot(f.root),before);
        }
    });
});

test('completion ignores absent generated directories and reports',async t=>{
    const f=await fixture(t);
    await f.put('coverage/results.txt','retain');
    await rm(join(f.root,'.log'));await rm(join(f.root,'modules/a/.status'));await rm(join(f.root,'modules/b/.profile'));
    const result=JSON.parse(await f.complete('--json')) as Result;
    await f.absent('coverage');
    assert.ok(!result.removals.some(r=>/\.(log|status|profile)$/.test(r.target)));
    assert.ok(result.removals.some(r=>r.target==='coverage'));
    assert.deepEqual((JSON.parse(await f.complete('--json')) as Result).removals,[]);
});

test('changed preflight evidence prevents all removals',async t=>{
    const f=await fixture(t),native=nativeCommandServices(()=>{},()=>{}).completionAccess!;
    let changed=false,applied=false;
    const r=await f.run(['admin','migration','complete'],{completionAccess:{...native,
        planTree:async(path,files)=>{
            const result=await native.planTree(path,files);
            if(!changed){changed=true;await f.put('version.txt','9.9.9');}
            return result;
        },
        apply:async(...args)=>{applied=true;return native.apply(...args);}
    }});
    assert.notEqual(r.status,0);assert.match(r.stderr,/Migration plan is stale/);
    assert.equal(applied,false);assert.equal(await f.read('version.txt'),'9.9.9');assert.ok(await f.read('laoban.json'));
    assert.ok(await f.read('.log'));assert.ok(await f.read('modules/a/package.details.json'));
});

test('completion does not follow symbolic links in requested cleanup targets',async t=>{
    const f=await fixture(t);
    await f.put('keep.txt','protected');
    try{await symlink(join(f.root,'keep.txt'),join(f.root,'modules/a/.profile'),'file');}
    catch(e){if(process.platform==='win32'){t.skip('symlink unavailable: '+String(e));return;}throw e;}
    const before=await snapshot(f.root),r=await f.run(['admin','migration','complete']);
    assert.notEqual(r.status,0);assert.match(r.stderr,/Expected ordinary cleanup file/);
    assert.deepEqual(await snapshot(f.root),before);
});
