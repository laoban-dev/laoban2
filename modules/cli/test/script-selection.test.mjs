import {createRequire} from 'node:module';
const sourcePreload=['--conditions=development',createRequire(import.meta.url).resolve('ts-node/dist/bin.js'),'--transpile-only','--project',fileURLToPath(new URL('../../../tsconfig.json',import.meta.url))];
// Behavioural ports from Haskell CliSpec (testScriptCommands/testPlanViews).
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm,stat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
const cli=fileURLToPath(new URL('../src/index.ts',import.meta.url));
const def=script=>({description:'test',script});
const step=(name,command,dependsOn=[],options={})=>({name,command,dependsOn,...options});
async function fixture(t){
    const root=await mkdtemp(join(tmpdir(),'laoban-selection-'));t.after(()=>rm(root,{recursive:true,force:true}));
    await mkdir(join(root,'.laoban'));
    const scripts={
        impact:def({command:'file:pwd',make:true,linksOrder:true}),
        pwd:def('file:pwd'),
        intent:def(['script:probe',{command:'global:echo unexpected',guard:'${options.clean}'}]),
        probe:def([{command:'global:echo ${options.mode} ${options.clean} ${args0}'},{command:'global:echo build-only',guard:{value:'${options.mode}',equals:'build'}}]),
        ordered:def([step('prepare','file:pwd'),step('compile','file:pwd',['prepare'],{linksOrder:true,guard:{value:'${module.enabled}'}}),step('test','file:pwd',['compile'])]),
        barrier:def([step('before','file:pwd'),step('fence','global:echo fence',[],{singleton:true,guard:false}),step('after','file:pwd')]),
        reduction:def([step('first','file:pwd'),step('second','file:pwd',['first']),step('third','file:pwd',['first','second'])]),
        omitted:def({command:'file:mkDir(never)',guard:false}),
        mutate:def('file:mkDir(created)'),
        invalid:def({command:'file:${missing}',guard:{value:'${module.enabled}'}})
    };
    await writeFile(join(root,'.laoban','laoban.yaml'),JSON.stringify({name:'script-project',scripts}));
    for(const [name,component,links,enabled] of [['alpha','example',[],undefined],['beta','other',['alpha'],true],['gamma','other',[],false]]){
        const dir=join(root,'modules',name);await mkdir(dir,{recursive:true});
        await writeFile(join(dir,'module.laoban.yaml'),JSON.stringify({name,component,links,enabled}));
    }
    const run=(...args)=>spawnSync(process.execPath,[...sourcePreload,cli,...args],{cwd:root,encoding:'utf8'});
    const success=(...args)=>{const r=run(...args);assert.equal(r.status,0,r.stderr);return r;};
    const inspect=(script,...args)=>JSON.parse(success(script,...args,'--json').stdout);
    return {root,run,success,inspect};
}
test('Haskell CLI module/component/project/folder intersection, local module, all, errors, ordinary execution',async t=>{
    const {root,run,success,inspect}=await fixture(t);
    const select=['--module','^alpha$','--component','^example$','--project','^script-project$','--folder','^modules/alpha$'];
    assert.deepEqual(inspect('pwd',...select,'--plan','normalised').nodes.map(n=>n.target.module),['alpha']);
    assert.equal(success('pwd',...select).stdout.trim().replaceAll('\\','/'),join(root,'modules','alpha').replaceAll('\\','/'));
    for(const opts of [['--project','^wrong$'],['-m','^alpha$','-c','^other$'],['--folder','^alpha$'],['-m','['],['-c','['],['--project','['],['--folder','[']]){
        const r=run('pwd',...opts,'--plan','normalised','--json');assert.notEqual(r.status,0);assert.equal(r.stdout,'');assert.ok(r.stderr);
    }
    const dir=join(root,'modules','beta');
    assert.deepEqual(inspect('pwd','--directory',dir,'--plan','normalised').nodes.map(n=>n.target.module),['beta']);
    assert.equal(inspect('pwd','--directory',dir,'--all','--plan','normalised').nodes.length,3);
    assert.notEqual(run('pwd','--directory',dir,'-m','^alpha$').status,0);
    // Selector must exclude bad active templates from other modules.
    assert.equal(inspect('invalid','-m','^gamma$','--plan','normalised').nodes.length,0);
    const invalid=run('invalid','-m','^beta$','--plan','normalised','--json');assert.notEqual(invalid.status,0);assert.equal(invalid.stdout,'');
});
test('Haskell CLI guard-contracted linked prerequisite outside all selectors; inspect and execute same DAG',async t=>{
    const {success,inspect}=await fixture(t);
    const select=['--project','^script-project$','-m','^beta$','-c','^other$'];
    const expanded=inspect('ordered',...select,'--plan','expanded','--no-reduction');
    const normal=inspect('ordered',...select,'--plan','normalised','--no-reduction');
    const omitted=expanded.nodes.find(n=>n.target.module==='alpha'&&n.step===2);
    const preparation=expanded.nodes.find(n=>n.target.module==='alpha'&&n.step===1);
    const beta=normal.nodes.find(n=>n.target.module==='beta'&&n.step===2);
    assert.equal(expanded.nodes.length,5);assert.equal(normal.nodes.length,4);
    assert.equal(omitted.action.reason,'missing');assert.equal(normal.skipped[0].id,omitted.id);
    assert.ok(expanded.edges.some(e=>e.from===beta.id&&e.to===omitted.id&&e.reasons.includes('links:links')));
    assert.ok(normal.edges.some(e=>e.from===beta.id&&e.to===preparation.id&&e.reasons.includes('via-skipped:'+omitted.id)&&e.reasons.includes('links:links')));
    for(const p of [expanded,normal]){const keys=new Set(p.nodes.map(n=>n.id));assert.ok(p.edges.every(e=>keys.has(e.from)&&keys.has(e.to)));}
    const lines=success('ordered',...select).stdout.trim().split(/\r?\n/).map(s=>s.replaceAll('\\','/').split('/').at(-1)).sort();
    assert.deepEqual(lines,['alpha','beta','beta','beta']);
});
test('Haskell CLI reduction and generation views agree; singleton selection and dry run are side-effect free',async t=>{
    const {root,success,inspect}=await fixture(t);
    for(const stage of [['--plan','expanded'],['--plan','normalised'],['-g']]){
        const reduced=inspect('reduction','-m','^alpha$',...stage),raw=inspect('reduction','-m','^alpha$',...stage,'--no-reduction');
        assert.deepEqual(reduced.nodes.map(n=>n.id),raw.nodes.map(n=>n.id));
        assert.equal(reduced.edges.length,2);assert.equal(raw.edges.length,3);
    }
    const p=inspect('barrier','-m','^alpha$','--plan','normalised');
    assert.equal(p.nodes.length,2);assert.ok(p.nodes.every(n=>n.target.module==='alpha'&&!n.singleton));
    assert.deepEqual([...p.singletons].sort(),p.nodes.map(n=>n.id).sort());assert.equal(p.skipped.length,1);
    assert.deepEqual(inspect('barrier','-m','^alpha$','-g'),p);
    const allSkipped=inspect('omitted','--plan','normalised');
    assert.equal(allSkipped.nodes.length,0);assert.equal(allSkipped.skipped.length,3);
    assert.equal(success('omitted').stdout,'');
    success('mutate','--dry-run');for(const name of ['alpha','beta','gamma'])await assert.rejects(stat(join(root,'modules',name,'created')));
});

test('CLI resolves intent for direct, script and ad-hoc forms; conflicting flags fail before discovery',async t=>{
    const {root,run,success,inspect}=await fixture(t);
    const p=inspect('intent','hello','--plan','normalised');
    assert.deepEqual(p,inspect('intent','hello','--make','--plan','normalised'));
    assert.deepEqual(p.options,{mode:'make',clean:false});
    assert.deepEqual(p.nodes.map(n=>n.action.command),['echo make false hello']);
    const b=inspect('intent','hello','--build','--plan','normalised');
    assert.deepEqual(b.options,{mode:'build',clean:false});
    assert.deepEqual(b.nodes.map(n=>n.action.command),['echo build false hello','echo build-only']);
    assert.deepEqual(inspect('intent','hello','--build','--plan','expanded').options,b.options);
    assert.match(success('script','intent','hello','--build').stdout,/build false hello/);
    assert.equal(success('run','global:echo ${options.mode}','--build').stdout.trim(),'build');
    assert.equal(success('intent','--','--build').stdout.trim(),'make false --build');
    for(const args of [['intent'],['script','intent'],['run','global:echo no']]){
        const conflict=run(...args,'--make','--build','--directory',join(root,'missing'));
        assert.notEqual(conflict.status,0);assert.match(conflict.stderr,/--make.*--build/);assert.equal(conflict.stdout,'');
    }
});

test('Git make/build selection shares the inspected and executable plan; ordinary scripts retain selection',async t=>{
    const {root,success,inspect}=await fixture(t);
    const git=(...args)=>{
        const r=spawnSync('git',['-C',root,...args],{encoding:'utf8'});
        assert.equal(r.status,0,r.stderr);
    };
    git('init','-q');git('config','user.name','Fixture');git('config','user.email','fixture@example.invalid');git('config','commit.gpgsign','false');
    await writeFile(join(root,'.gitignore'),'.laoban/sessions/\n.log\n');
    git('add','.');git('commit','-qm','initial');
    await writeFile(join(root,'modules','beta','changed.txt'),'changed');
    git('add','.');git('commit','-qm','beta changed');
    const make=inspect('impact','--plan','normalised');
    assert.deepEqual(make.impact,{changed:['beta'],affected:['beta'],reason:'last-commit'});
    assert.deepEqual(make.nodes.map(n=>n.target.module),['beta']);
    assert.equal(make.skipped.find(n=>n.target.module==='gamma').action.reason,'unaffected');
    assert.equal(make.skipped.find(n=>n.target.module==='alpha').action.reason,'unaffected');
    assert.equal(make.edges.length,0);
    assert.deepEqual(inspect('impact','--build','--plan','normalised').nodes.map(n=>n.target.module).sort(),['alpha','beta','gamma']);
    assert.equal(inspect('impact','-m','^gamma$','--plan','normalised').nodes.length,0);
    assert.equal(inspect('pwd','--plan','normalised').nodes.length,3);
    const lines=success('impact').stdout.trim().split(/\r?\n/).map(s=>s.replaceAll('\\','/').split('/').at(-1));
    assert.deepEqual(lines,['beta']);
    await writeFile(join(root,'modules','gamma','dirty.txt'),'untracked');
    const dirty=inspect('impact','--plan','normalised');
    assert.deepEqual(dirty.impact.affected,['gamma']);
    assert.deepEqual(dirty.nodes.map(n=>n.target.module),['gamma']);
    await writeFile(join(root,'.laoban','shared.txt'),'shared');
    const full=inspect('impact','--plan','normalised');
    assert.deepEqual(full.impact.changed,['gamma']);
    assert.equal(full.impact.fullValidation,true);
    assert.equal(full.impact.affected.length,3);
    const debug=success('impact','--dry-run','--debug','--focus','scripts').stdout;
    assert.match(debug,/Impact: Full validation .*3 workspace modules required; 1 directly changed/);
    const build=inspect('impact','--build','--plan','normalised');
    assert.equal(build.impact.changed,null);
    assert.equal(build.impact.fullValidation,true);
});
