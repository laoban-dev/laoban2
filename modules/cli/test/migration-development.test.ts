import {test} from 'node:test';
import type {TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,readdir,rm,access,realpath} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,dirname,basename} from 'node:path';
import {execFileSync} from 'node:child_process';
import {decodeArchive} from '@laoban/zip-io';
import {runCli} from '../test-support/cli-fixture';

const config='.laoban/laoban.yaml',init='.laoban/init.yaml',instructions='.laoban/AI_DELIVERY.md';
async function fixture(t:TestContext){
    const root=await realpath(await mkdtemp(join(tmpdir(),'laoban-dev-migration-')));
    t.after(()=>rm(root,{recursive:true,force:true}));
    const put=async(path:string,value:string|object)=>{
        const target=join(root,path);
        await mkdir(dirname(target),{recursive:true});
        await writeFile(target,typeof value==='string'?value:JSON.stringify(value));
    };
    const read=(path:string)=>readFile(join(root,path),'utf8');
    const run=async(...args:string[])=>{const r=await runCli(root,args);assert.equal(r.status,0,r.stderr+'\n'+r.stdout);return r.stdout;};
    const develop=(...args:string[])=>run('admin','migration','development',...args);
    const absent=(path:string)=>assert.rejects(access(join(root,path)));
    return {root,put,read,run,develop,absent};
}

test('development repairs only missing identity and resources, with stable name precedence and dry-run',async t=>{
    for(const scenario of [
        {legacy:'legacy-project',packageName:'@acme/package',expected:'legacy-project'},
        {packageName:'@acme/package',expected:'@acme/package'},
        {packageName:'   '},
        {},
        {legacy:'legacy-project',packageName:'@acme/package',current:'chosen',expected:'chosen'}
    ])await t.test(scenario.expected??'directory fallback',async t=>{
        const f=await fixture(t);
        const original='# Authored comment\ndescription: Existing project\nproperties:\n  custom: 42\n'+(scenario.current?'name: '+scenario.current+'\n':'');
        await f.put(config,original);
        if(scenario.legacy)await f.put('laoban.json',{name:scenario.legacy});
        if(scenario.packageName!==undefined)await f.put('package.json',{name:scenario.packageName});
        const expected=scenario.expected??basename(f.root);
        const preview=await f.develop('--dry-run','--json');
        assert.equal((JSON.parse(preview) as {name:string}).name,expected);
        assert.equal(await f.read(config),original);
        await f.absent(init);await f.absent(instructions);
        await f.develop();
        const after=await f.read(config);
        assert.match(after,/# Authored comment/);assert.match(after,/custom: 42/);
        assert.ok(after.includes(expected));
        if(scenario.current)assert.equal(after,original);
        const authored='prompt: Custom task ${taskId}\n';
        await f.put(init,authored);await f.put(instructions,'Custom delivery instructions\n');
        const repeat=JSON.parse(await f.develop('--json')) as {files:{action:string}[]};
        assert.ok(repeat.files.every(file=>file.action==='unchanged'));
        assert.equal(await f.read(config),after);
        assert.equal(await f.read(init),authored);
        assert.equal(await f.read(instructions),'Custom delivery instructions\n');
        await f.absent('.laoban/config.yaml');
    });
});

test('invalid task context aborts development repair before creating or changing anything',async t=>{
    const f=await fixture(t);
    const original='description: Existing project\n';
    await f.put(config,original);
    await f.put(init,'prompt: Task ${unknown}\n');
    const r=await runCli(f.root,['admin','migration','development']);
    assert.notEqual(r.status,0);assert.match(r.stderr,/Unknown init.yaml prompt variable/);
    assert.equal(await f.read(config),original);await f.absent(instructions);
});

test('migration all supplies real task and patch prerequisites, and readiness detects their loss',async t=>{
    const f=await fixture(t);
    await f.put('laoban.json',{templates:{node:'templates/node'}});
    await f.put('version.txt','1.2.3');
    await f.put('templates/node/.template.json',{files:{'package.json':{templated:'${}',postProcess:'packageJson()'}}});
    await f.put('templates/node/package.json',{name:'${packageDetails.name}',version:'${version}',scripts:{build:'echo build',test:'echo test'}});
    await f.put('modules/a/package.details.json',{name:'a',template:'node'});
    await f.put('package.json',{name:'@acme/migrated',private:true,workspaces:['modules/*']});
    const all=['admin','migration','all','--pnpm-version','11.25.0'];
    await f.run(...all,'--dry-run');await f.absent(config);
    await f.run(...all);
    assert.match(await f.read(config),/@acme\/migrated/);
    const status=()=>f.run('admin','migration','status');
    assert.match(await status(),/Ready for verification/);
    const original=await f.read(config);
    const unnamed=original.replace(/^name:.*\n/m,'');
    assert.notEqual(unnamed,original);
    await f.put(config,unnamed);await rm(join(f.root,init));await rm(join(f.root,instructions));
    const incomplete=await status();
    assert.match(incomplete,/explicit project name/);assert.match(incomplete,/init.yaml is missing/);
    assert.doesNotMatch(incomplete,/Ready for verification/);
    assert.match(await f.run('admin','migration','status','--diagnostics'),/init.yaml is missing/);
    await f.develop();
    assert.match(await status(),/Ready for verification/);
    const taskInit=await f.read(init);
    await f.put(init,'prompt: Task ${task}\ncontext:\n  - type: file\n    path: missing.md\n');
    const blocked=await status();assert.match(blocked,/Blocked/);assert.match(blocked,/missing.md/);
    const rejected=await runCli(f.root,['admin','migration','development']);
    assert.notEqual(rejected.status,0);assert.match(rejected.stderr,/missing.md/);
    await f.put(init,taskInit);
    await f.absent('.laoban/config.yaml');
    // Use a real Git repository and an empty project-specific intake directory, not the developer's Downloads.
    await mkdir(join(f.root,'incoming'));
    await f.put('.laoban/config.yaml',{patches:{directory:'incoming'}});
    const git=(...args:string[])=>execFileSync('git',args,{cwd:f.root,encoding:'utf8'});
    git('init','-q');git('add','.');git('-c','user.name=Test','-c','user.email=test@example.invalid','commit','-qm','migrated project');
    await f.run('patch','status');
    assert.match(await f.run('task','start','Migration review'),/Starter ZIP:/);
    const archive=(await readdir(f.root)).find(n=>n.startsWith('review-')&&n.endsWith('.zip'));
    assert.ok(archive);
    const entries=decodeArchive(await readFile(join(f.root,archive)));
    const task=entries.find(e=>e.path==='.laoban/handover/task.json');assert.ok(task);
    assert.deepEqual(JSON.parse(new TextDecoder().decode(task.bytes)),{version:1,project:'@acme/migrated',thread:{id:'migration-review',title:'Migration review'}});
    assert.ok(entries.some(e=>e.path==='.laoban/handover/context/'+instructions));
});
