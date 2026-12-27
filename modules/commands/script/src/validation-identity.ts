import type {ReadyCandidate,PlannedReport} from '@laoban/script-runner';

// Only resolved definitions are comparable. Sort object keys, not arrays:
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
    return 'v1:'+digest(canonical([definition,report?
        ['report',relative(report.directory),reportDefinition]:
        ['execution',target.module,[...(action.validationMembers??candidate.members)].sort()]]));
}
