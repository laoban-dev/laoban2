import {isDocumentObject} from '@laoban/config-discovery';
import {errors,value} from '@laoban/errors';
import type {ErrorsOr} from '@laoban/errors';
import {isGitSnapshot} from '@laoban/module-discovery';
import type {GitSnapshot} from '@laoban/module-discovery';
import {validObservationSession} from '@laoban/session';
import type {SessionDataAccess} from '@laoban/session';

export type RecoveryScript='publishPackages'|'tagRelease';
export const isRecoveryScript=(name:string|undefined):name is RecoveryScript=>name==='publishPackages'||name==='tagRelease';

const metadata=(invocation:unknown)=>{
    if(!isDocumentObject(invocation)||!isDocumentObject(invocation.metadata))return undefined;
    return invocation.metadata;
};
const cleanRevision=(git:unknown):string|undefined=>
    isGitSnapshot(git)&&git.kind==='repository'&&!git.dirty?git.commitSha??undefined:undefined;

/** The full publish starts before the release commit. Only the nested upload
 * invocation identifies the post-commit revision, including on interruption. */
export async function releaseRevision(data:SessionDataAccess,root:string,session:string,script:RecoveryScript):Promise<string|undefined>{
    const invocation=metadata(await data.invocation(root,session));
    if(invocation?.command==='publishPackages')return cleanRevision(invocation.git);
    if(invocation?.command==='preparePublish'&&script==='publishPackages'){
        // Independent preparation is also useful, provided it successfully
        // completed on the same clean committed revision.
        const result=await data.result(root,session);
        if(!isDocumentObject(result)||result.schema!==1||result.session!==session||result.succeeded!==true||
            !isDocumentObject(result.completionMetadata))return undefined;
        const start=cleanRevision(invocation.git);
        return start&&start===cleanRevision(result.completionMetadata.git)?start:undefined;
    }
    if(invocation?.command!=='publish')return undefined;
    return (await recordedUpload(data,root,session))?.revision;
}

/** The child identity is also the source of any durable upload outcome. */
export async function recordedUpload(data:SessionDataAccess,root:string,session:string):Promise<{id:string;revision:string|undefined}|undefined>{
    const uploads=(await data.invocationIds(root,session)).filter(id=>/^\d+-publishPackages$/.test(id));
    if(uploads.length!==1)return undefined;
    const child=uploads[0]!;
    const document=await data.invocationMetadata(root,session,child);
    if(!isDocumentObject(document)||document.schema!==1||document.session!==session||
        document.invocationId!==child||document.rootCommand!=='publish')return undefined;
    const upload=metadata(document.invocation);
    return upload?.command==='publishPackages'?{id:child,revision:cleanRevision(upload.git)}:undefined;
}

export async function checkPublicationRecovery(data:SessionDataAccess,root:string,script:RecoveryScript,session:string|undefined,git:GitSnapshot):Promise<ErrorsOr<void>>{
    const refused='Release recovery refused: ';
    if(!session)return errors(refused+'identify the original release with laoban '+script+' --build --session <session-id>. No release commands were run.');
    if(!validObservationSession(session))return errors(refused+'invalid release session identifier. No release commands were run.');
    let expected:string|undefined;
    try{expected=await releaseRevision(data,root,session,script);}catch{/* Unavailable evidence cannot authorise recovery. */}
    if(!expected)return errors(refused+'session '+session+' does not establish a clean release commit. Inspect laoban admin log --session '+session+'; do not retry against an unverified revision. No release commands were run.');
    const actual=git.kind==='repository'?git.commitSha:null;
    if(actual!==expected)return errors(refused+'HEAD does not match the release commit recorded in session '+session+'.',
        'Expected: '+expected,'Current:  '+(actual??'unavailable'),
        'Return to the original clean release checkout, inspect Git and registry state, then retry. No release commands were run.');
    return value(undefined);
}
