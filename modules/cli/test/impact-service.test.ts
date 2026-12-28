import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,mkdir,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
import {localFileAccess,readLocalDirectoryEntries,readLocalTextFile} from '@laoban/filesystem-local';
import {createLocalWalker} from '@laoban/directory-walker-local';
import {createLocalModuleServices} from '@laoban/module-discovery/local';
import {standardFileFormats} from '@laoban/config-discovery';
import {yamlFileFormat} from '@laoban/yaml-format';
import {revisionSnapshot} from '@laoban/module-discovery';
import {profileGitProcesses} from '@laoban/node-git';
import {defaultExecutionContext,newInMemoryProfiling} from '@laoban/observability';
import {nativeImpactService} from '../src/impact-service';

test('historical graphs come from pinned Git trees and use module discovery boundaries',async()=>{
    const root=await mkdtemp(join(tmpdir(),'laoban-impact-'));
    const git=(...args:string[])=>execFileSync('git',['-C',root,...args],{encoding:'utf8'}).trim();
    const put=async(file:string,text:string)=>{const absolute=join(root,file);await mkdir(join(absolute,'..'),{recursive:true});await writeFile(absolute,text);};
    try{
        git('init','-q');git('config','user.name','test');git('config','user.email','test@example.invalid');
        await put('.laoban/laoban.yaml','name: fixture\n');
        await put('a/module.laoban.yaml','name: a\n');
        await put('b/module.laoban.yaml','name: b\nlinks: [a]\n');
        await put('c/module.laoban.yaml','name: c\n');
        await put('.laobanIgnore','ignored/\n');
        await put('ignored/module.laoban.yaml','name: ignored\n');
        await put('nested/.laoban/laoban.yaml','name: nested\n');
        await put('nested/hidden/module.laoban.yaml','name: hidden\n');
        git('add','.');git('commit','-qm','before');const before=revisionSnapshot(git('rev-parse','HEAD'));
        await put('b/module.laoban.yaml','name: b\n');await put('c/module.laoban.yaml','name: c\nlinks: [a]\n');
        await put('a/code.ts','export {};\n');git('add','.');git('commit','-qm','after');const after=revisionSnapshot(git('rev-parse','HEAD'));
        await put('c/module.laoban.yaml','name: dirty\n');const status=git('status','--porcelain');
        const formats=standardFileFormats(yamlFileFormat);
        const local=createLocalModuleServices(localFileAccess,createLocalWalker(readLocalDirectoryEntries,readLocalTextFile).walkProjectFilesWith,formats);
        const service=nativeImpactService(localFileAccess,formats,local.discoverLocalProject);
        const {profiling,snapshot}=newInMemoryProfiling();
        const context={...defaultExecutionContext(()=>{}),profiling:(name:string)=>{assert.equal(name,'impact');return profiling;}};
        const previous=process.env.GIT_TRACE2_EVENT;
        const result=await profileGitProcesses(async env=>{
            process.env.GIT_TRACE2_EVENT=env.GIT_TRACE2_EVENT;
            try{return await service(root,before,after,context);}
            finally{if(previous===undefined)delete process.env.GIT_TRACE2_EVENT;else process.env.GIT_TRACE2_EVENT=previous;}
        },profile=>{
            assert.equal(profile.incomplete,0);
            assert.equal(profile.samples['git.cat-file']?.length,2);
            assert.equal(profile.samples['git.ls-tree']?.length,2);
        });
        assert.deepEqual(result.impact,{kind:'known',value:{changed:['a','b','c'],affected:['a','b','c'],fullValidation:false}});
        assert.equal(result.version,2);
        const samples=snapshot();
        assert.equal(samples.get('impact.total')?.length,1);
        assert.equal(samples.get('impact.discover')?.length,2);
        assert.equal(samples.get('impact.walk')?.length,2);
        assert.ok((samples.get('impact.git.blob')?.length??0)>=8);
        assert.ok((samples.get('impact.parse.yaml')?.length??0)>=8);
        assert.equal(samples.get('impact.graph.construct')?.length,2);
        assert.equal(samples.get('impact.graph.ripple')?.length,2);
        assert.deepEqual(await service(root,before,after),result);
        assert.ok(!('beforeGraph' in result)&&!('afterGraph' in result));
        const working=await service(root,after,{kind:'working-tree'});
        assert.deepEqual(working.impact,{kind:'known',value:{changed:['c','dirty'],affected:['c','dirty'],fullValidation:false}});
        assert.equal(git('status','--porcelain'),status);assert.equal(git('rev-parse','HEAD'),after.kind==='revision'?after.sha:'');
        await put('.laoban/laoban.yaml','name: changed\n');
        const full=await service(root,after,{kind:'working-tree'});
        assert.deepEqual(full.impact,{kind:'known',value:{changed:['c','dirty'],affected:['a','b','c','dirty'],fullValidation:true}});
    }finally{await rm(root,{recursive:true,force:true});}
});
