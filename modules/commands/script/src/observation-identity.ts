import {moduleDirectoryAbsolute,normalPath} from '@laoban/module-discovery';
import type {OwnedModule,ProjectIdentity} from '@laoban/module-discovery';
import type {PathOperations} from '@laoban/filesystem';
import type {ReadyCandidate,PlannedReport} from '@laoban/script-runner';
import {sessionInstanceId} from '@laoban/session';
import type {Session} from '@laoban/session';
import type {ReportTarget} from './script-results';
import {validationIdentity} from './validation-identity';

interface ObservationContext {
    readonly paths:PathOperations;
    readonly root:string;
    readonly members:readonly OwnedModule[];
    readonly fallbackProject:ProjectIdentity;
    readonly displayDirectory:(path:string)=>string;
    readonly session:Session;
    readonly check:boolean;
    readonly digest: ((data:string)=>string)|undefined;
}

const attribution=(project:ProjectIdentity,owner:OwnedModule|undefined)=>({
    project:owner?.project.name??project.name,module:owner?.module.name??null,component:owner?.module.component??null
});

const observationDirectory=(paths:PathOperations,root:string,directory:string):string=>{
    const offset=paths.relative(root,directory);
    const outside=paths.isAbsolute(offset)||offset==='..'||offset.startsWith('..'+paths.sep);
    return normalPath(paths,outside?directory:offset||'.');
};

const checkDefinition=(context:ObservationContext,candidate:ReadyCandidate,report?:PlannedReport)=>
    context.digest?{checkDefinition:validationIdentity(candidate,context.displayDirectory,context.digest,report)}:{};

function commandIdentity(context:ObservationContext,candidate:ReadyCandidate,project:ProjectIdentity,owner:OwnedModule|undefined,logPath:string){
    const {session,paths,root}=context;
    return {...(context.check?{command:candidate.action.command}:{}),...checkDefinition(context,candidate),
        session:session.id,instance:sessionInstanceId(session,candidate.id),
        invocation:session.invocationId?session.rootCommand??candidate.rootScript:candidate.rootScript,logPath,
        ...(session.invocationId?{invocationId:session.invocationId}:{}),
        script:candidate.path.at(-1)?.script??candidate.rootScript,step:candidate.step,
        directory:observationDirectory(paths,root,candidate.action.directory),attribution:attribution(project,owner)};
}

const ownerDirectory=(context:ObservationContext,project:ProjectIdentity,owner:OwnedModule|undefined):string=>
    context.displayDirectory(owner?moduleDirectoryAbsolute(context.paths,owner.project,owner.module):project.directory);

function reportTarget(context:ObservationContext,candidate:ReadyCandidate,project:ProjectIdentity,identity:ReturnType<typeof commandIdentity>,report:PlannedReport):ReportTarget{
    const {definition,index,module,directory}=report;
    const owner=context.members.find(m=>m.module.name===module);
    return {definition,directory,ownerDirectory:ownerDirectory(context,project,owner),archiveRoot:context.root,
        identity:{...identity,...checkDefinition(context,candidate,report),instance:JSON.stringify([identity.instance,'report',index,module]),
            directory:context.displayDirectory(directory),attribution:attribution(project,owner),
            reportSource:{instance:identity.instance,project:identity.attribution.project,module:identity.attribution.module,file:definition.file,
                ...(definition.archive?{archive:definition.archive}:{})}}};
}

export function observationTargets(context:ObservationContext,candidate:ReadyCandidate,logPath:string){
    const owner=context.members.find(m=>m.module.name===candidate.target.module);
    const project=owner?.project??context.members.find(m=>candidate.members.includes(m.module.name))?.project??context.fallbackProject;
    const identity=commandIdentity(context,candidate,project,owner,logPath);
    const reports=(candidate.action.reports??[]).map(report=>reportTarget(context,candidate,project,identity,report));
    return {identity,reports,ownerDirectory:ownerDirectory(context,project,owner)};
}
