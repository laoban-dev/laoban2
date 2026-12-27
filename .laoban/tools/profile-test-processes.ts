// Opt-in --require preload for the native Node test runner. One temporary
// directory per run; children publish independent profiles on exit.
import {mkdtempSync,writeFileSync,readFileSync,readdirSync,rmSync,writeSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,relative} from 'node:path';
import {systemClock,newInMemoryProfiling} from '../../modules/utils/observability/src';
import {installProcessProfiler} from './process-profile';
import {installTestStageProfiler} from './test-stage-profile';
import {formatTestProcessProfiles} from './process-profile-report';
import type {FileProfile} from './process-profile-report';

const directoryKey='LAOBAN_TEST_PROCESS_PROFILE_DIRECTORY';
function profileTestRun():void{
    const directory=process.env[directoryKey]??mkdtempSync(join(tmpdir(),'laoban-test-process-profile-'));
    const parent=process.env[directoryKey]===undefined;
    if(parent)process.env[directoryKey]=directory;
    const started=systemClock.monotonicNanoseconds();
    const collector=newInMemoryProfiling();
    // Parent launches test workers; their whole lifetimes are not extra work
    // to add to the child process totals. Measure parent only for overall wall.
    if(!parent||process.execArgv.includes('--test-isolation=none')){
        installProcessProfiler(systemClock,collector.profiling);
        installTestStageProfiler(collector.profiling);
    }
    process.once('exit',()=>{
        const elapsedNs=systemClock.monotonicNanoseconds()-started;
        const samples=[...collector.snapshot()];
        try{
            if(!parent){
                const file=relative(process.cwd(),process.argv[1]??'(test)').replace(/\\/g,'/');
                writeFileSync(join(directory,process.pid+'.json'),JSON.stringify({file,elapsedNs,samples} satisfies FileProfile),{flag:'wx'});
                return;
            }
            const files=readdirSync(directory).filter(name=>/^\d+\.json$/.test(name)).map(name=>JSON.parse(readFileSync(join(directory,name),'utf8')) as FileProfile);
            if(samples.length)files.push({file:'(in-process tests)',elapsedNs,samples});
            writeFileSync(1,formatTestProcessProfiles(files,elapsedNs));
        }catch{writeSync(2,'Native test process profiling incomplete\n');}
        finally{if(parent)try{rmSync(directory,{recursive:true,force:true});}catch{writeSync(2,'Could not clean temporary process profile\n');}}
    });
}
profileTestRun();
