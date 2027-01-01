import {acquireReleaseHistory,releaseNotesPath} from '@laoban/command-patch';
import type {ReleaseCommandServices,ReleaseComparison} from '@laoban/command-patch';
import {readProjectVersion} from '@laoban/module-discovery';
import {valueOrThrow} from '@laoban/errors';
import type {LocalFileAccess} from '@laoban/config-discovery';
import type {ReleaseInspectionQueries,ReleaseNotes} from '@laoban/gui';

type Services=ReleaseCommandServices;

async function readNotes(files:LocalFileAccess,root:string,version:string):Promise<ReleaseNotes>{
    const path=releaseNotesPath(version),parts=path.split('/');
    const inspect=files.inspectEntry??files.inspect;
    let current=root;
    for(const [index,part] of parts.entries()){
        current=files.paths.join(current,part);
        const kind=await inspect(current);
        if(kind===undefined)return {kind:'missing',version,path};
        if(kind!==(index===parts.length-1?'file':'directory'))return {kind:'unavailable',version,path};
    }
    return {kind:'recorded',version,path,text:new TextDecoder().decode(await files.readBytes(current))};
}
async function notes(services:Services,root:string,version?:string):Promise<ReleaseNotes>{
    try{
        const gitRoot=await services.patchAccess.root(root);
        const selected=version??valueOrThrow(await readProjectVersion(services.configFiles,gitRoot,services.formats));
        return selected===undefined?{kind:'missing'}:await readNotes(services.configFiles,gitRoot,selected);
    }catch{return {kind:'unavailable',...(version?{version}:{})};}
}
export function releaseInspectionQueries(services:Services,root:string):ReleaseInspectionQueries{
    const acquire=()=>acquireReleaseHistory(services.releaseAccess,root);
    const detail=async(comparison:ReleaseComparison)=>({comparison,notes:await notes(services,root,comparison.target?.version)});
    return {
        history:async()=>(await acquire()).history(),
        changes:async since=>detail((await acquire()).changes(since)),
        show:async version=>detail((await acquire()).show(version)),
        patch:async number=>(await acquire()).patch(number)
    };
}
