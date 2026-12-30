import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname,join,resolve} from 'node:path';
import {runCliProcess} from '../test-support/cli-fixture';

const components=['agent-viewer','ai','ai-timemachine','cas','cel-graph','cobolts','cobolts1','cobolts2',
    'event-source','extraction','file-loaders','git-history','gui','knowledge-extractor','knowledge-maintenance',
    'repository-tools','scoped-references','security','timemachine','timemachine-delivery','utils','value-types'];
const roles=['portable','application','infrastructure','assembly','test'];
const rootYaml='name: cobol-ts\narchitecture:\n  roles: [portable, application, infrastructure, assembly, test]\n  requireRole: true\n  requireComponent: true\n';
interface MembershipResult {
    status:boolean;
    evidence:{architecture:{moduleCount:number;violations:{module:string;file:string;message:string}[]}};
    measurements:{architecture:{membership:{values:Record<string,number>}}};
}

test('development CLI accepts COBOL-TS membership configuration with independent role and component vocabularies',async t=>{
    const root=await mkdtemp(join(tmpdir(),'laoban-cobol-membership-'));
    t.after(()=>rm(root,{recursive:true,force:true}));
    const put=async(file:string,contents:string)=>{
        const path=join(root,file);await mkdir(dirname(path),{recursive:true});await writeFile(path,contents);
    };
    await put('.laoban/laoban.yaml',rootYaml);
    await put('.laoban/metrics.yaml','architecture:\n  membership:\n    enforcement: gate\n');
    await put('.laoban/components.yaml',components.map(name=>name+':\n  description: '+name).join('\n')+'\n');
    for(const [i,component] of components.entries()){
        await put('modules/'+component+'/module.laoban.yaml','name: "@cobol-ts/'+component+'"\ncomponent: '+component+'\nrole: '+roles[i%roles.length]+'\n');
    }
    // Use the real development process, external project directory and legacy
    // metrics alias exactly as used by the COBOL-TS quality script.
    const run=(...flags:string[])=>runCliProcess(resolve(__dirname,'../../..'),['admin','metrics','check','--directory',root,...flags]);
    const pass=run('--json','--record');
    assert.equal(pass.status,0,pass.stderr+pass.stdout);
    const result=JSON.parse(pass.stdout) as MembershipResult;
    assert.equal(result.status,true);
    assert.equal(result.evidence.architecture.moduleCount,22);
    assert.deepEqual(result.evidence.architecture.violations,[]);
    assert.deepEqual(result.measurements.architecture.membership.values,Object.fromEntries(['@workspace',...components].map(c=>[c,0])));
    assert.deepEqual(JSON.parse(await readFile(join(root,'.laoban/metrics-result.json'),'utf8')),result);

    await put('modules/utils/module.laoban.yaml','name: "@cobol-ts/time"\ncomponent: util\n');
    const fail=run();
    assert.equal(fail.status,1);
    assert.match(fail.stdout,/@cobol-ts\/time/);
    assert.match(fail.stdout,/Unknown component "util".*modules\/utils\/module[.]laoban[.]yaml.*[.]laoban\/components[.]yaml/);
    assert.match(fail.stdout,/Architectural role required.*Allowed roles: portable, application, infrastructure, assembly, test/);

    await put('.laoban/laoban.yaml','name: cobol-ts\narchitecture:\n  requireRole: true\n');
    const invalid=run();
    assert.equal(invalid.status,1);
    assert.match(invalid.stderr,/architecture[.]requireRole is true, but architecture[.]roles is not defined.*[.]laoban\/laoban[.]yaml/);
    assert.doesNotMatch(invalid.stdout,/Membership findings/);
});
