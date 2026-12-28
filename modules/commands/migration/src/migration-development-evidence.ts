import {validateTaskInit} from '@laoban/config-discovery';
import type {LocalFileAccess,StructuredFileFormats} from '@laoban/config-discovery';
import {nonBlank} from '@laoban/module-discovery';

export const developmentConfig='.laoban/laoban.yaml';
export const developmentResources=['.laoban/init.yaml','.laoban/AI_DELIVERY.md'] as const;
export interface DevelopmentEvidence {readonly missing:readonly string[];readonly errors:readonly string[]}

/** Inspect only prerequisites for AI delivery, not runtime history or machine-local settings. */
export async function inspectDevelopment(files:LocalFileAccess,root:string,formats:StructuredFileFormats,name:string|undefined):Promise<DevelopmentEvidence>{
    const missing:string[]=[],errors:string[]=[];
    if(!nonBlank(name))missing.push(developmentConfig+' requires an explicit project name');
    for(const path of developmentResources){
        try{
            const kind=await (files.inspectEntry??files.inspect)(files.paths.join(root,path));
            if(kind===undefined)missing.push(path+' is missing');
            else if(kind!=='file')errors.push(path+': expected an ordinary file');
        }catch(e){errors.push(String(e));}
    }
    if(!missing.length&&!errors.length&&nonBlank(name)){
        try{await validateTaskInit(files,root,formats,name);}
        catch(e){errors.push(e instanceof Error?e.message:String(e));}
    }
    return {missing,errors};
}
