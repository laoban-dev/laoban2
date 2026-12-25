import {workspaceExecutions,workspaceTimeline} from '@laoban/session';
import type {ProfileRecord,StatusRecord} from '@laoban/session';
import {errors,value} from '@laoban/errors';
import type {ErrorsOr} from '@laoban/errors';
import {formatHistoryDuration,historyTable} from './history-format';
import type {HistoryOptions} from './history-command';

const serial=(n:bigint)=>n<=BigInt(Number.MAX_SAFE_INTEGER)?Number(n):String(n);
const clean=(s:string)=>s.replace(/[\u0000-\u001f\u007f-\u009f]/g,' ');
const status=(success:boolean|null)=>success===null?'unknown':success?'passed':'failed';

export function inspectTimeline(root:string,options:HistoryOptions,profiles:readonly ProfileRecord[],statuses:readonly StatusRecord[]):ErrorsOr<string>{
    const execution=workspaceExecutions(profiles,statuses).filter(e=>!options.successful||e.succeeded===true).at(-1);
    if(!execution)return errors('No matching recorded workspace execution');
    const timeline=workspaceTimeline(execution,profiles,statuses);
    if(!timeline)return errors('Selected workspace execution has no monotonic interval data; run it again with timeline-capable recording');
    const {groups,durationNs,peakConcurrency,succeeded,missingTimingInstances,...identity}=timeline;
    if(options.json)return value(JSON.stringify({root,...identity,durationNs:serial(durationNs),peakConcurrency,
        succeeded,missingTimingInstances,groups:groups.map((g,i)=>({...g,group:i+1,startNs:serial(g.startNs),finishNs:serial(g.finishNs),durationNs:serial(g.durationNs)}))})+'\n');
    const width=32;
    const scale=durationNs===0n?1n:durationNs;
    const bar=(start:bigint,end:bigint)=>{
        const left=Number(start*BigInt(width)/scale);
        const right=Number((end*BigInt(width)+scale-1n)/scale);
        return '['+' '.repeat(left)+(start===end?'':'#'.repeat(Math.max(1,right-left)))+
            ' '.repeat(Math.max(0,width-(start===end?left:Math.max(left+1,right))))+']';
    };
    const label=(modules:readonly string[])=>modules.length===1?modules[0]!:modules.length>1?modules.length+' modules':'(no module reports)';
    const header='Timeline: '+clean(identity.script)+' step '+identity.step+' (session '+clean(identity.session)+')\n'+
        'Workspace execution: '+formatHistoryDuration(durationNs)+' ('+status(succeeded)+')\n'+
        'Observed groups: '+groups.length+'; peak concurrent groups: '+peakConcurrency+'\n'+
        'Module counts reflect observed reports, not planned membership.\n';
    const table=historyTable([['GROUP','MODULES','START','FINISH','TIME','STATUS','TIMELINE'],...groups.map((g,i)=>[
        String(i+1),label(g.modules),formatHistoryDuration(g.startNs),formatHistoryDuration(g.finishNs),formatHistoryDuration(g.durationNs),
        status(g.succeeded),bar(g.startNs,g.finishNs)])],i=>i===0||i>=2&&i<=4);
    const detail=options.full?'Recorded group members and instance identities:\n'+groups.map((g,i)=>
        'Group '+(i+1)+': '+clean(g.instance)+'\n'+(g.modules.length?g.modules.map(m=>'  '+clean(m)).join('\n'):'  (no module reports)')+'\n').join('')+'\n':'';
    const missing=missingTimingInstances.length?'Status recorded without timing; concurrency may be incomplete:\n'+missingTimingInstances.map(i=>'  '+clean(i)).join('\n')+'\n\n':'';
    // Put verbose evidence first so the timeline remains visible at the prompt.
    return value(detail+missing+header+table);
}
