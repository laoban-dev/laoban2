import type {FailureAttention,ResolutionPlan} from './resolution-planner';

const description=(f:FailureAttention)=>[f.failure.check,f.failure.module??'(unknown module)',f.failure.label].filter(Boolean).join(' ');
function detail(f:FailureAttention):string{
    return (f.actionability==='investigate'?'INVESTIGATE ':'INSUFFICIENT EVIDENCE ')+description(f)+
        ' — '+f.confidence+'\n  Observed: '+f.observedAt.map(r=>r.slice(0,12)).join(', ')+
        '\n  Candidates: '+(f.candidates.map(c=>'#'+c.number+' '+c.key).join(', ')||'(unknown)')+'\n';
}

/** The default projection is for the developer, not a trace of the planner. */
export function formatResolutionPlan(project:string,plan:ResolutionPlan,full=false):string{
    const actionable=plan.failures.filter(f=>f.actionability==='investigate');
    const insufficient=plan.failures.length-actionable.length;
    const lines=['Resolution plan — '+project,'HEAD '+(full?plan.head:plan.head.slice(0,12))+' — '+plan.headVerification.toUpperCase()];
    if(plan.rebases.length)lines.push('', 'Rebase required ('+plan.rebases.length+')',...plan.rebases.map(r=>'  #'+r.number+' '+r.key+(full?' ('+r.session+')':'')));
    if(actionable.length){
        lines.push('', 'Investigate ('+actionable.length+')');
        for(const f of actionable.slice(0,full?actionable.length:5))lines.push('  '+description(f)+' — '+f.candidates.length+' candidate(s): '+
            f.candidates.slice(0,3).map(c=>'#'+c.number).join(', ')+(f.candidates.length>3?', …':''));
        if(!full&&actionable.length>5)lines.push('  … '+(actionable.length-5)+' more; use --full.');
    }
    if(insufficient)lines.push('',insufficient+' unresolved failure observation(s) lack enough evidence for attribution.');
    if(plan.recommended.some(a=>a.action==='retry'))lines.push('Next: verify current HEAD (laoban check --all --build).');
    else if(plan.recommended.some(a=>a.action==='wait'))lines.push('Verification pending. If no check is running, verify current HEAD (laoban check --all --build).');
    else if(plan.recommended.some(a=>a.action==='inspect'))lines.push('Next: inspect the current failed check before assigning historical causes.');
    else if(!plan.recommended.length)lines.push('No recommended actions from recorded evidence.');
    if(full&&plan.failures.length)lines.push('', 'Failure details',...plan.failures.map(f=>detail(f).trimEnd()));
    if(full)lines.push('Historical sessions outside HEAD ancestry: '+plan.historicalSessions.length);
    else lines.push('Use --full for details or --json for evidence.');
    return lines.join('\n')+'\n';
}
