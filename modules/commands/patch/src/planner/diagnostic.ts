import {registerCommand} from '@laoban/cli-transport';
import type {CliTypeclass} from '@laoban/cli-transport';
import {runWithObservability} from '@laoban/command-support';
import type {GlobalOptions} from '@laoban/command-support';
import type {PatchServices,AttentionView} from '../index';
import type {Scope} from '../project-scope';
import {scope} from '../project-scope';
import {operationalPlan,resolutionDecision,resolutionQueue} from '../attention-selection';
import {renderResolutionPlan} from './format-plan';
import {projectPlan} from './plan-outcomes';
import {resolutionAction} from '../attention-outcomes';
import {recommendation,formatRecommendation} from '../resolution-recommendation';

/** Read the same operational snapshot as status and resolve. No session
 * allocation, archive, lock or write. */
export function registerPlannerDiagnostic<C>(cli:CliTypeclass<C>,root:C,parent:C,services:PatchServices,inspect:(q:Scope)=>Promise<AttentionView>):void{
    registerCommand(cli,parent,{name:'plan',description:'Inspect the evidence-driven resolution plan (read-only)',
        options:[{flags:'--directory <path>',description:'Directory within the target Git project'},{flags:'--full',description:'Include failure attribution details'},{flags:'--json',description:'Include structured plan and normalised evidence'}],
        action:async(_args:[],options:{directory?:string;json?:boolean;full?:boolean})=>runWithObservability(cli.options<GlobalOptions>(root),services.output,async()=>{
            const q=await scope(services,options);
            if(!services.readPlannerEvidence||!services.patchAccess.revisionHistory)throw Error('Planner evidence acquisition unavailable');
            const view=await inspect(q);
            if(!view.plan||!view.normalised)throw Error('Planner evidence acquisition unavailable');
            const decision=resolutionDecision(view),plan=operationalPlan(view.plan,decision);
            const next=recommendation(resolutionAction(view,decision));
            if(options.json){
                const {outstanding,recovered}=plan.verificationAssessment;
                const report={...plan,verificationAssessment:{outstanding,recovered}};
                services.output(JSON.stringify({project:q.project,plan:report,evidence:view.normalised,resolutionQueue:resolutionQueue(decision),recommendedAction:next},null,2)+'\n');return;}
            services.output(renderResolutionPlan(q.project,projectPlan(plan,decision),options.full,formatRecommendation(next)));
        })});
}
