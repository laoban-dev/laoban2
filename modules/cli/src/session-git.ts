import {join} from 'node:path';
import {isDocumentObject,readLocalDocument} from '@laoban/config-discovery';
import type {LocalFileAccess} from '@laoban/config-discovery';
import {isGitSnapshot} from '@laoban/module-discovery/local';
import type {GitSnapshot} from '@laoban/module-discovery/local';
import {validObservationSession} from '@laoban/session';

/** The historical display is based only on the saved invocation, never Git. */
export async function readSessionGit(files:LocalFileAccess,root:string,session:string):Promise<GitSnapshot|undefined>{
    if(!validObservationSession(session))return undefined;
    try{
        const inspect=files.inspectEntry??files.inspect;
        let directory=root;
        for(const part of ['.laoban','sessions',session]){
            directory=join(directory,part);
            if(await inspect(directory)!=='directory')return undefined;
        }
        const file=join(directory,'session.json');
        if(await inspect(file)!=='file')return undefined;
        const result=await readLocalDocument(files.readBytes,file);
        if('errors' in result)return undefined;
        const doc=result.value;
        if(!isDocumentObject(doc)||doc.schema!==1||doc.session!==session||
            !isDocumentObject(doc.invocation)||!isGitSnapshot(doc.invocation.git))return undefined;
        return doc.invocation.git;
    }catch{return undefined;}
}
export function formatGitSnapshot(git:GitSnapshot):string{
    if(git.kind==='unavailable')return 'Git: unavailable';
    const subject=git.commitMessage?.split(/\r?\n/,1)[0]?.replace(/[\u0000-\u001f\u007f-\u009f]/g,' ')??'';
    return 'Git: '+(git.commitSha?.slice(0,12)??'(no commit)')+(git.dirty?' [dirty]':'')+(subject?' — '+subject:'');
}
