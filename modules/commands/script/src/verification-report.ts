import {isErrors} from '@laoban/errors';
import type {ExecutionPlan,RunResult} from '@laoban/script-runner';

/** A projection of this invocation's terminal outcomes, never historical
 * status rows (which may refer to other selections or release versions). */
export function renderVerificationReport(result:RunResult,plan:ExecutionPlan,version:string|undefined,
                                         session:string,recordingErrors:readonly string[],options:{full?:boolean;json?:boolean}):string{
    const rows=result.results.map(r=>{
        const node=plan.graph.nodes.get(r.id)!;
        const status=r.kind==='success'?'published':r.kind==='failed'&&isErrors(r.outcome)&&r.outcome.reference==='npm:E404'?'not-visible':'unknown';
        const problems=r.kind==='blocked'?['Blocked by failed prerequisite']:isErrors(r.outcome)?r.outcome.errors:
            r.kind==='failed'?['Exit code '+(r.outcome.value.kind==='exited'?r.outcome.value.code:'unknown')]:[];
        return {module:node.target.module,directory:node.action.directory,status,errors:problems};
    });
    const summary={total:rows.length,published:rows.filter(r=>r.status==='published').length,
        notVisible:rows.filter(r=>r.status==='not-visible').length,unknown:rows.filter(r=>r.status==='unknown').length};
    if(options.json)return JSON.stringify({version:version??null,session,summary,rows,recordingErrors})+'\n';
    const visible=options.full?rows:rows.filter(r=>r.status!=='published');
    const label=(r:typeof rows[number])=>r.module??r.directory;
    const width=Math.max('PACKAGE'.length,...visible.map(r=>label(r).length));
    const lines=visible.length?[
        'PACKAGE'.padEnd(width)+'  STATUS       DETAILS',
        ...visible.map(r=>label(r).padEnd(width)+'  '+r.status.toUpperCase().padEnd(11)+'  '+r.errors.join('; '))
    ]:[];
    lines.push((version?'Version '+version+' — ':'')+summary.total+' checked: '+summary.published+' published, '+summary.notVisible+' not visible, '+summary.unknown+' unknown');
    if(!rows.length)lines.push('No publish-enabled packages selected.');
    lines.push('Session: '+session);
    if(recordingErrors.length)lines.push('Recording errors: '+recordingErrors.length);
    return lines.join('\n')+'\n';
}
