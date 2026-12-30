import {projectPlan} from './plan-outcomes';
import type {ResolutionDecision} from '../attention-selection';
import type {DeliveryIdentity} from '../evidence/contract';
import type {FailureAttention,ResolutionPlan} from './resolution-planner';
import type {UnverifiedDelivery} from './delivery-attention';

export const describeFailure=(f:FailureAttention)=>[f.failure.check,f.failure.module??'(unknown module)',f.failure.label].filter(Boolean).join(' ');
const taskName=(d:DeliveryIdentity)=>d.task?.title??'Unknown task';
const changeName=(d:DeliveryIdentity)=>d.task&&d.key.startsWith(d.task.id+'/')?d.key.slice(d.task.id.length+1):d.key;
const deliveryName=(d:DeliveryIdentity)=>'#'+d.number+' '+taskName(d)+' — '+changeName(d);

function detail(f:FailureAttention):string{
    return (f.actionability==='investigate'?'INVESTIGATE ':f.actionability==='ignored'?'IGNORED ':f.actionability==='historical'?'HISTORICAL (before green) ':'INSUFFICIENT EVIDENCE ')+describeFailure(f)+
        ' — '+f.confidence+'\n  Last green or compatible scope pass: '+(f.lastKnownGood.map(r=>r.slice(0,12)).join(', ')||'unknown')+'\n  Observed: '+f.observedAt.map(r=>r.slice(0,12)).join(', ')+
        '\n  Candidates: '+(f.candidates.map(deliveryName).join(', ')||'(none established)')+
        (f.verificationOwners?.length?'\n  Direct check owner (not module-impact proof): '+f.verificationOwners.map(deliveryName).join(', '):'')+
        (f.uncertainCandidates.length?'\n  Uncertain: '+f.uncertainCandidates.map(c=>deliveryName(c)+' ('+c.reason+')').join(', '):'')+
        (f.excludedCandidates.length?'\n  Outside recorded impact: '+f.excludedCandidates.map(deliveryName).join(', '):'')+
        (f.attributionGaps.length?'\n  Evidence gaps: '+f.attributionGaps.join(', '):'')+'\n';
}

function unverifiedLines(rows:readonly UnverifiedDelivery[],full:boolean):string[]{
    if(!rows.length)return [];
    const visible=full?rows:rows.slice(0,10);
    const groups=new Map<string,UnverifiedDelivery[]>();
    for(const row of visible){
        const id=row.task?.id??'';
        const group=groups.get(id)??[];group.push(row);groups.set(id,group);
    }
    const lines=['','Awaiting verification ('+rows.length+')'];
    for(const group of groups.values()){
        lines.push('  '+taskName(group[0]!));
        for(const row of group)lines.push('    #'+row.number+' '+changeName(row)+(full?' @ '+row.revision+' ('+row.session+') — '+row.state:''));
    }
    if(visible.length<rows.length)lines.push('  … '+(rows.length-visible.length)+' more; use --full.');
    return lines;
}

/** The default projection is for the developer, not a trace of the planner. */
export function formatResolutionPlan(project:string,plan:ResolutionPlan,full=false,decision?:ResolutionDecision):string{
    return renderResolutionPlan(project,projectPlan(plan,decision),full);
}
export function renderResolutionPlan(project:string,model:ReturnType<typeof projectPlan>,full=false,recommendation=''):string{
    const {plan,actionable,commissioned,insufficient,historical,ignored,currentUnattributed,legacy,queue,advice,operational}=model;
    const lines=['Resolution plan — '+project,'HEAD '+(full?plan.head:plan.head.slice(0,12))+' — '+plan.headVerification.toUpperCase()];
    if(plan.rebases.length)lines.push('', 'Rebase required ('+plan.rebases.length+')',...plan.rebases.map(r=>'  '+deliveryName(r)+(full?' ('+r.session+')':'')));
    lines.push(...unverifiedLines(plan.unverified,full));
    const awaiting=plan.pendingCorrections;
    if(awaiting.length){
        lines.push('', 'Corrections awaiting verification');
        for(const c of awaiting)lines.push('  #'+c.target.number+' — response #'+c.response.number+' integrated; verify affected scope');
    }
    if(actionable.length){
        lines.push('', 'Investigate ('+actionable.length+') — earliest delivery first');
        for(const f of actionable){
            lines.push('  '+describeFailure(f),
                '    Last green or compatible scope pass: '+(f.lastKnownGood.map(r=>r.slice(0,12)).join(', ')||'unknown'),
                '    First failed: '+f.firstObserved.map(r=>r.slice(0,12)).join(', '),
                '    '+(f.candidates.length-(f.verificationOwners?.length??0))+' deliveries with recorded module impact; '+f.uncertainCandidates.length+' uncertain; '+f.excludedCandidates.length+' outside impact.'+(f.verificationOwners?.length?' Direct check owner offered for investigation (not impact proof).':''));
        }
        lines.push('', 'Investigation queue ('+queue.length+' conversation handover(s))');
        for(const g of queue){
            const first=g.members[0]!.delivery;
            lines.push('  '+taskName(first)+' — task resolve '+first.number);
            for(const m of g.members)lines.push('    #'+m.delivery.number+' '+changeName(m.delivery));
            const scopes=[...new Set(g.members.flatMap(m=>m.failures.map(describeFailure)))];
            if(actionable.length>1)lines.push('    Scope: '+scopes.join('; '));
        }
    }
    if(historical)lines.push('',historical+' historical failure group(s) predate a later whole-project green; evidence retained, no new investigation.');
    if(commissioned)lines.push('',commissioned+' unresolved failure group(s) already commissioned'+(operational?' or not currently actionable':'')+'; see task status.');
    if(insufficient)lines.push('',insufficient+' unresolved failure observation(s) lack enough evidence for attribution.');
    if(currentUnattributed.length)lines.push('Current failed scope:',...currentUnattributed.slice(0,full?currentUnattributed.length:3).map(f=>'  '+describeFailure(f)));
    if(plan.ignoredRebases.length||ignored)lines.push('Ignored: '+plan.ignoredRebases.length+' rebase(s), '+ignored+' failure group(s) (evidence retained).');
    if(legacy.length)lines.push('', 'Other resolution handovers',...legacy.map(g=>'  #'+g[0]!.number+' '+(g[0]!.title??g[0]!.thread??'Unknown task')+' — '+g[0]!.state));
    if(recommendation)lines.push(recommendation.trimEnd());
    else switch(advice.kind){
        case 'resolve':lines.push(advice.number===undefined?'Next: laoban task resolve':'Next: laoban task resolve '+advice.number+' (or laoban task resolve)');break;
        case 'retry':lines.push('Next: verify current HEAD (laoban check --all --build).');break;
        case 'wait':lines.push('Verification pending; no completed result recorded. Verify when ready (laoban check --all --build).');break;
        case 'inspect':lines.push('Next: laoban admin log --failure --session '+advice.session+' --clip');break;
        case 'none':lines.push('No recommended actions from recorded evidence.');break;
        case 'unspecified':break;
    }
    if(full&&plan.ignoredRebases.length)lines.push('', 'Ignored rebases',...plan.ignoredRebases.map(r=>'  '+deliveryName(r)+' ('+r.session+')'));
    if(full&&plan.failures.length)lines.push('', 'Failure details',...plan.failures.map(f=>detail(f).trimEnd()));
    if(full)lines.push('Historical sessions outside HEAD ancestry: '+plan.historicalSessions.length);
    else lines.push('Use --full for details or --json for evidence.');
    return lines.join('\n')+'\n';
}
