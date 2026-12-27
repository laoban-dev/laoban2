import {registerCommand} from '@laoban/cli-transport';
import type {CliTypeclass} from '@laoban/cli-transport';
import {runWithObservability} from '@laoban/command-support';
import type {GlobalOptions} from '@laoban/command-support';
import type {PatchServices} from '../index';
import {scope} from '../project-scope';
import {planResolution} from './resolution-planner';

/** Separate inspection surface; the existing status/receive/resolve paths
 * remain unchanged. No session allocation, archive, lock or write. */
export function registerPlannerDiagnostic<C>(cli:CliTypeclass<C>,root:C,parent:C,services:PatchServices):void{
    registerCommand(cli,parent,{name:'plan',description:'Inspect the experimental evidence-driven resolution plan (read-only)',
        options:[{flags:'--directory <path>',description:'Directory within the target Git project'},{flags:'--json',description:'Include structured plan and normalised evidence'}],
        action:async(_args:[],options:{directory?:string;json?:boolean})=>runWithObservability(cli.options<GlobalOptions>(root),services.output,async()=>{
            const q=await scope(services,options);
            if(!services.readPlannerEvidence||!services.patchAccess.revisionHistory)throw Error('Planner evidence acquisition unavailable');
            const [evidence,history]=await Promise.all([services.readPlannerEvidence(q.root,q.project),services.patchAccess.revisionHistory(q.root,q.head)]);
            const plan=planResolution(evidence,history);
            if(options.json){services.output(JSON.stringify({project:q.project,plan,evidence},null,2)+'\n');return;}
            services.output('Experimental resolution plan — '+q.project+'\nHEAD '+q.head+' — '+plan.headVerification.toUpperCase()+'\n');
            for(const r of plan.rebases)services.output('REBASE #'+r.number+' '+r.key+' ('+r.session+')\n');
            for(const f of plan.failures)services.output('INVESTIGATE '+f.failure.check+' '+(f.failure.module??'(unknown module)')+' — '+f.confidence+
                '\n  Observed: '+f.observedAt.map(r=>r.slice(0,12)).join(', ')+'\n  Candidates: '+(f.candidates.map(c=>'#'+c.number+' '+c.key).join(', ')||'(unknown)')+'\n');
            for(const a of plan.recommended.filter(a=>a.action==='retry'||a.action==='wait'))services.output(a.action.toUpperCase()+' '+a.reference+'\n');
            if(!plan.recommended.length)services.output('No recommended actions from recorded evidence.\n');
            services.output('Diagnostic only. Human developers commission investigations; existing patch status and resolve remain authoritative for the current workflow.\n');
        })});
}
