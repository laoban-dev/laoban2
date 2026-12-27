import type {ReadyCandidate,PlannedReport} from '@laoban/script-runner';

// Sort object keys, not arrays:
// call sites and extraction rules can be order-sensitive.
const canonical=(data:unknown):string=>JSON.stringify(data,(_key,value:unknown)=>
    value!==null&&typeof value==='object'&&!Array.isArray(value)?
        Object.fromEntries(Object.entries(value).sort(([a],[b])=>a<b?-1:a>b?1:0)):value);

export function validationIdentity(candidate:ReadyCandidate,relative:(path:string)=>string,
    digest:(data:string)=>string,report?:PlannedReport):string{
    const {rootScript,path,step,target,action}=candidate;
    const definition=[rootScript,path,step,target.scope,action.executor,action.command,relative(action.directory)];
    // Archive location is storage policy, not a different diagnostic producer.
    const reportDefinition=report?{scope:report.definition.scope,file:report.definition.file,
        extractor:report.definition.extractor,extract:report.definition.extract,
        optional:report.definition.optional??false,clean:report.definition.clean}:undefined;
    // A module report is the declared result of a logical check. The native
    // producer can run it alone, with other modules, or in a different
    // partition. Its rendered command and membership are execution evidence,
    // not the definition of that module's verification.
    if(report&&report.module!==null)return 'v2:'+digest(canonical([
        rootScript,path,step,report.module,relative(report.directory),reportDefinition
    ]));
    // A command result or workspace report has no independent module proof.
    // Retain the exact execution-scope identity for these aggregate results.
    return 'v1:'+digest(canonical([definition,report?
        ['report',relative(report.directory),reportDefinition]:
        ['execution',target.module,[...(action.validationMembers??candidate.members)].sort()]]));
}
