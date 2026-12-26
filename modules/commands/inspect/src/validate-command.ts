import {moduleContextsMatching} from '@laoban/module-discovery';
import {validateProjectFiles,standardCompileRule,validationGroups} from '@laoban/generation';
import {errors} from '@laoban/errors';
import {reportOutcome} from '@laoban/command-support';
import type {ExecutionContext} from '@laoban/observability';
import type {InspectCommandServices} from './index';

export interface ValidateOptions {readonly directory?:string;readonly full?:boolean;readonly json?:boolean}
export async function validateCommand(context:ExecutionContext,services:InspectCommandServices,options:ValidateOptions):Promise<void>{
    const report=<T>(r:import('@laoban/errors').ErrorsOr<T>)=>reportOutcome(r,services.error);
    const {configFiles,formats}=services,paths=configFiles.paths;
    const workspace=report(await services.loadWorkspace(options.directory??services.cwd()));
    const contexts=report(moduleContextsMatching(paths,()=>true,workspace));
    if(!services.updateAccess)throw Error('Validation file access is unavailable');
    const result=await validateProjectFiles(paths,formats,contexts,async (m,file)=>{
        const found=await services.updateAccess!(m.project.directory).observe(m.module.directory,file);
        if(found.kind==='directory')throw Error('Expected ordinary file');
        return found.kind==='file'?found.bytes:undefined;
    },[standardCompileRule(paths)]);
    const groups=validationGroups(result);
    const passed=!result.findings.length;
    context.output(options.json?JSON.stringify({...result,passed,groups})+'\n':
        ['Project validation: '+(passed?'PASSED':'FAILED'),'Modules inspected: '+result.modules,
            ...groups.map(g=>'ERROR ['+g.code+']: '+g.message+' ('+g.count+' affected)'),
            ...(options.full?result.findings.map(f=>'  '+f.project+' / '+f.directory+'/'+f.file+': '+f.message):
                passed?[]:['Run laoban admin validate --full for details.'])].join('\n')+'\n');
    if(!passed)report(errors('Project validation failed'));
}
