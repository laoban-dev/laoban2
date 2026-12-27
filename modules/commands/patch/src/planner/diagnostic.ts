import {registerCommand} from '@laoban/cli-transport';
import type {CliTypeclass} from '@laoban/cli-transport';
import {runWithObservability} from '@laoban/command-support';
import type {GlobalOptions} from '@laoban/command-support';
import type {PatchServices} from '../index';
import {scope} from '../project-scope';
import {planResolution} from './resolution-planner';
import {formatResolutionPlan} from './format-plan';

/** Separate inspection surface; the existing status/receive/resolve paths
 * remain unchanged. No session allocation, archive, lock or write. */
export function registerPlannerDiagnostic<C>(cli:CliTypeclass<C>,root:C,parent:C,services:PatchServices):void{
    registerCommand(cli,parent,{name:'plan',description:'Inspect the experimental evidence-driven resolution plan (read-only)',
        options:[{flags:'--directory <path>',description:'Directory within the target Git project'},{flags:'--full',description:'Include failure attribution details'},{flags:'--json',description:'Include structured plan and normalised evidence'}],
        action:async(_args:[],options:{directory?:string;json?:boolean;full?:boolean})=>runWithObservability(cli.options<GlobalOptions>(root),services.output,async()=>{
            const q=await scope(services,options);
            if(!services.readPlannerEvidence||!services.patchAccess.revisionHistory)throw Error('Planner evidence acquisition unavailable');
            const [evidence,history]=await Promise.all([services.readPlannerEvidence(q.root,q.project,undefined,q.gitDirectory),services.patchAccess.revisionHistory(q.root,q.head)]);
            const plan=planResolution(evidence,history);
            if(options.json){services.output(JSON.stringify({project:q.project,plan,evidence},null,2)+'\n');return;}
            services.output(formatResolutionPlan(q.project,plan,options.full));
        })});
}
