import type {DeliveryIdentity} from '../evidence/contract';
import type {FailureAttention,ResolutionPlan} from './resolution-planner';
import {pendingCorrections} from './corrections';
import type {UnverifiedDelivery} from './delivery-attention';

export const describeFailure=(f:FailureAttention)=>[f.failure.check,f.failure.module??'(unknown module)',f.failure.label].filter(Boolean).join(' ');
const taskName=(d:DeliveryIdentity)=>d.task?.title??'Unknown task';
const changeName=(d:DeliveryIdentity)=>d.task&&d.key.startsWith(d.task.id+'/')?d.key.slice(d.task.id.length+1):d.key;
const deliveryName=(d:DeliveryIdentity)=>'#'+d.number+' '+taskName(d)+' — '+changeName(d);

function detail(f:FailureAttention):string{
    return (f.actionability==='investigate'?'INVESTIGATE ':f.actionability==='ignored'?'IGNORED ':'INSUFFICIENT EVIDENCE ')+describeFailure(f)+
        ' — '+f.confidence+'\n  Observed: '+f.observedAt.map(r=>r.slice(0,12)).join(', ')+
        '\n  Candidates: '+(f.candidates.map(deliveryName).join(', ')||'(none established)')+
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
export function formatResolutionPlan(project:string,plan:ResolutionPlan,full=false):string{
    const recommended=new Set(plan.recommended.filter(a=>a.action==='investigate').map(a=>a.reference));
    const actionable=plan.failures.filter(f=>f.actionability==='investigate'&&recommended.has(f.failure.id));
    const commissioned=plan.failures.filter(f=>f.actionability==='investigate'&&!recommended.has(f.failure.id)).length;
    const insufficient=plan.failures.filter(f=>f.actionability==='insufficient-evidence').length;
    const ignored=plan.failures.filter(f=>f.actionability==='ignored').length;
    const lines=['Resolution plan — '+project,'HEAD '+(full?plan.head:plan.head.slice(0,12))+' — '+plan.headVerification.toUpperCase()];
    if(plan.rebases.length)lines.push('', 'Rebase required ('+plan.rebases.length+')',...plan.rebases.map(r=>'  '+deliveryName(r)+(full?' ('+r.session+')':'')));
    lines.push(...unverifiedLines(plan.unverified,full));
    const awaiting=pendingCorrections(plan.corrections);
    if(awaiting.length){
        lines.push('', 'Corrections awaiting verification');
        for(const c of awaiting)lines.push('  #'+c.target.number+' — response #'+c.response.number+' integrated; verify affected scope');
    }
    if(actionable.length){
        lines.push('', 'Investigate ('+actionable.length+')');
        for(const f of actionable.slice(0,full?actionable.length:5))lines.push('  '+describeFailure(f)+' — '+f.candidates.length+' candidate(s): '+
            f.candidates.slice(0,3).map(c=>'#'+c.number+' '+taskName(c)).join(', ')+(f.candidates.length>3?', …':'')+
            (f.confidence==='ambiguous'?' (other evidence uncertain)':''));
        if(!full&&actionable.length>5)lines.push('  … '+(actionable.length-5)+' more; use --full.');
    }
    if(commissioned)lines.push('',commissioned+' unresolved failure group(s) already commissioned; see task status.');
    if(insufficient)lines.push('',insufficient+' unresolved failure observation(s) lack enough evidence for attribution.');
    const currentUnattributed=plan.failures.filter(f=>f.actionability==='insufficient-evidence'&&f.failure.stable&&
        plan.headSession!==undefined&&f.observedSessions.includes(plan.headSession));
    if(currentUnattributed.length)lines.push('Current failed scope:',...currentUnattributed.slice(0,full?currentUnattributed.length:3).map(f=>'  '+describeFailure(f)));
    if(plan.ignoredRebases.length||ignored)lines.push('Ignored: '+plan.ignoredRebases.length+' rebase(s), '+ignored+' failure group(s) (evidence retained).');
    if(actionable.length||plan.rebases.length)lines.push('Next: laoban task resolve');
    else if(plan.recommended.some(a=>a.action==='retry'))lines.push('Next: verify current HEAD (laoban check --all --build).');
    else if(plan.recommended.some(a=>a.action==='wait'))lines.push('Verification pending; no completed result recorded. Verify when ready (laoban check --all --build).');
    else if(plan.headVerification==='failed'&&plan.headSession)lines.push('Next: laoban log --failure --session '+plan.headSession+' --clip');
    else if(!plan.recommended.length)lines.push('No recommended actions from recorded evidence.');
    if(full&&plan.ignoredRebases.length)lines.push('', 'Ignored rebases',...plan.ignoredRebases.map(r=>'  '+deliveryName(r)+' ('+r.session+')'));
    if(full&&plan.failures.length)lines.push('', 'Failure details',...plan.failures.map(f=>detail(f).trimEnd()));
    if(full)lines.push('Historical sessions outside HEAD ancestry: '+plan.historicalSessions.length);
    else lines.push('Use --full for details or --json for evidence.');
    return lines.join('\n')+'\n';
}
