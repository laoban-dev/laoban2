import {registerCommand} from '@laoban/cli-transport';
import type {CliTypeclass} from '@laoban/cli-transport';
import {runWithObservability} from '@laoban/command-support';
import type {GlobalOptions} from '@laoban/command-support';
import {revisionSnapshot} from '@laoban/module-discovery';
import type {PatchServices} from '../index';
import {sha} from '../delivery/validation';

/** Read-only diagnostic of the exact service used after delivery integration. */
export function registerImpactDiagnostic<C>(cli:CliTypeclass<C>,root:C,parent:C,services:PatchServices):void{
    registerCommand(cli,parent,{name:'impact',description:'Inspect module impact between two immutable Git revisions (read-only)',
        arguments:[{syntax:'<before>',description:'Full before commit SHA'},{syntax:'<after>',description:'Full after commit SHA'}],
        options:[{flags:'--directory <path>',description:'Directory within the target Git project'}],
        action:async([before,after]:[string,string],options:{directory?:string})=>runWithObservability(cli.options<GlobalOptions>(root),services.output,async context=>{
            if(!sha(before)||!sha(after))throw Error('Supply two full Git commit SHAs (use git rev-parse)');
            if(!services.impactService)throw Error('Impact service unavailable');
            const directory=await services.patchAccess.root(options.directory??services.cwd());
            const result=await services.impactService(directory,revisionSnapshot(before),revisionSnapshot(after),context);
            services.output(JSON.stringify(result,null,2)+'\n');
            if(result.impact.kind==='missing')throw Error('Impact analysis incomplete: '+result.impact.reasons.join('; '));
        })});
}
