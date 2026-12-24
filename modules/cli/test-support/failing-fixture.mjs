// Shared fixtures for the failing integration test files.
import {createRequire} from 'node:module';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readdir,rm,cp,stat,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

const require=createRequire(import.meta.url);
const {runCommander}=require('@laoban/cli-commander');
const {nativeCommandServices,registerCommands}=require('../src/commands');
const {localObservationStore}=require('@laoban/session/local');
const {valueOrThrow:ok}=require('@laoban/errors');
const workspace=fileURLToPath(new URL('../../../',import.meta.url));
async function fixture(t,{jest=false,nodeModules=[],jestModules=[],reverseRunners=false,changes}={}){
    const root=await mkdtemp(join(tmpdir(),'laoban-failing-'));
    t.after(()=>rm(root,{recursive:true,force:true}));
    const config=join(root,'.laoban');await mkdir(config);
    const parents=['common','typescript',...(reverseRunners?['jest','node-test']:['node-test','jest'])];
    for(const name of parents)await cp(join(workspace,'.laoban','bundles',name+'.yaml'),join(config,name+'.yaml'));
    await writeFile(join(config,'laoban.yaml'),JSON.stringify({name:'fixture',parents,properties:{testRunner:jest?'jest':'node'},scripts:{
        retry:{description:'Retry per module',status:true,script:{command:'file:mkDir(ran)',linksOrder:true}},
        strict:{description:'Only valid for b',status:true,script:'file:${module.retryCommand}'},
        custom:{description:'Compose via template',script:'script:${args0}'}
    }}));
    const modules=[['a',[]],['b',['a']],['c',['b']],['d',['c']],['e',[]],['f',[]]];
    for(const [name,links] of modules){
        const directory=join(root,'modules',name);await mkdir(directory,{recursive:true});
        await writeFile(join(directory,'module.laoban.yaml'),JSON.stringify({name,language:'typescript',links,component:name==='b'?'client':'lib',...(name==='b'?{retryCommand:'pwd'}:{}),...(nodeModules.includes(name)?{testRunner:'node'}:jestModules.includes(name)?{testRunner:'jest'}:{})}));
    }
    const store=localObservationStore(config);
    let ordinal=0;
    const add=async(module,script,succeeded,{project='fixture',invocation='check',session='2026-01-01-001-check',time=1,directory='modules/'+module}={})=>
        store.appendStatus({schemaVersion:1,session,instance:'fixture-'+(++ordinal),invocation,script,step:1,
            directory,finishedAt:new Date(Date.UTC(2026,0,1,0,0,time)).toISOString(),succeeded,exitCode:succeeded?0:1,
            errors:succeeded?[]:['failure'],warnings:[],attribution:{project,module,component:null}},directory);
    const run=async(...args)=>{
        let stdout='',stderr='';
        const output={writeOut:s=>{stdout+=s},writeErr:s=>{stderr+=s}};
        const services={...nativeCommandServices(output.writeOut,output.writeErr),cwd:()=>root,
            changes:changes??(async()=>{throw Error('Unexpected Git read in --failing mode')})};
        let code;
        try{code=await runCommander({name:'laoban',description:'test'},
            (cli,command)=>registerCommands(cli,command,services),args,output);}
        catch(e){code=1;stderr+=(e.errors??[String(e)]).join('\n')+'\n';}
        return {code,stdout,stderr};
    };
    const success=async(...args)=>{const r=await run(...args);assert.equal(r.code,0,r.stderr);return r.stdout;};
    const plan=async(...args)=>JSON.parse(await success(...args,'--failing','--dry-run','--json'));
    return {root,config,store,add,run,success,plan};
}
// Optional real Jest integration. No dependency is added to this Node-based repo.
// Supply the installed Jest CLI path to exercise cross-process cache behaviour.
const jestCli=process.env.LAOBAN_TEST_JEST_CLI;

export {require, ok, workspace, fixture, jestCli};
