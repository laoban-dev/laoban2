import type {PathOperations} from '@laoban/config-discovery';
import {errors,value,isErrors,flatMapErrorsOr,mapErrorsOr,makeErrorFromException} from '@laoban/errors';
import type {ErrorsOr} from '@laoban/errors';
import {decodeDocument,encodeDocument,workspaceMarker} from '@laoban/config-discovery';
import type {LocalFileAccess,StructuredFileFormats} from '@laoban/config-discovery';
import {parseVersionState} from '@laoban/script-config';
import type {VersionState} from '@laoban/script-config';

export const versionFileName='version.yaml';
export interface VersionSnapshot {
    readonly state:VersionState;
    readonly bytes:Uint8Array;
}
/** The optional version file is authored knowledge. Reject malformed files
 * and nonordinary paths; absence alone is valid for unversioned projects. */
export async function readVersionSnapshot(files:LocalFileAccess,root:string,formats:StructuredFileFormats):Promise<ErrorsOr<VersionSnapshot|undefined>>{
    const path=workspaceMarker(files.paths,root,versionFileName);
    try{
        const kind=await (files.inspectEntry??files.inspect)(path);
        if(kind===undefined)return value(undefined);
        if(kind!=='file')return errors(path+': expected an ordinary file');
        const bytes=new Uint8Array(await files.readBytes(path));
        const state=flatMapErrorsOr(decodeDocument(files.paths,path,bytes,formats),parseVersionState);
        return isErrors(state)?errors(...state.errors.map(e=>path+': '+e)):value({bytes,state:state.value});
    }catch(e){return makeErrorFromException('Read '+path,e);}
}
export async function readProjectVersion(files:LocalFileAccess,root:string,formats:StructuredFileFormats):Promise<ErrorsOr<string|undefined>>{
    return mapErrorsOr(await readVersionSnapshot(files,root,formats),snapshot=>snapshot?.state.version);
}
/** Retain the existing quoted version and field order, but use the injected codec. */
export function encodeVersionState(paths:Pick<PathOperations,'extname'>,state:VersionState,formats:StructuredFileFormats):ErrorsOr<Uint8Array>{
    return encodeDocument(paths,versionFileName,{version:state.version,alpha:state.alpha,beta:state.beta,rc:state.rc},formats,{quoteStrings:true});
}
