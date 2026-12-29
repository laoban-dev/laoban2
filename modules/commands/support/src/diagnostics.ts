import {valueOrThrow} from '@laoban/errors'
import type {ErrorsOr} from '@laoban/errors'
import type {Output} from '@laoban/observability'

/** Domain diagnostics remain structured up to the presentation boundary. */
export function reportOutcome<T>(result: ErrorsOr<T>, errorOutput: Output): T {
    for (const warning of result.warnings ?? []) errorOutput('Warning: ' + warning + '\n')
    return valueOrThrow(result)
}

/** Diagnostic commands are safe to copy into a shell; unusual package names
 * still have the whole-session fallback. Always pin the failing session. */
export function failureLogCommands(session:string,packages:Iterable<string>):string[]{
    const suffix=/^[0-9][A-Za-z0-9_-]{0,99}$(?![\s\S])/.test(session)?' --session '+session:'';
    const names=[...new Set(packages)].filter(p=>/^[A-Za-z0-9@][A-Za-z0-9@._/-]*$(?![\s\S])/.test(p)).sort();
    return [...names.map(p=>'laoban admin log -p '+p+suffix),'laoban admin log'+suffix];
}
export function failureLogHints(session:string,packages:Iterable<string>,evidenceOnly=false):string{
    return (evidenceOnly?'Recording failed.':'Your task failed.')+' To see the logs run:\n'+
        failureLogCommands(session,packages).map(command=>'   '+command).join('\n');
}
