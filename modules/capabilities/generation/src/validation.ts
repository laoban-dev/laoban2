import {decodeDocument,isDocumentObject} from '@laoban/config-discovery';
import type {DocumentValue,PathOperations,StructuredFileFormats} from '@laoban/config-discovery';
import type {ModuleContext} from '@laoban/module-discovery';
import {isErrors} from '@laoban/errors';

export interface FileRequirement {
    readonly code:string;
    readonly file:string;
    readonly field:readonly string[];
    readonly message:string;
}
export interface ValidationFinding {
    readonly code:string;
    readonly project:string;
    readonly module:string;
    readonly directory:string;
    readonly file:string;
    readonly message:string;
}
export type ValidationRead=(context:ModuleContext,file:string)=>Promise<Uint8Array|undefined>;
export type ValidationRule=(context:ModuleContext)=>readonly FileRequirement[];
export interface ValidationResult {
    readonly modules:number;
    readonly findings:readonly ValidationFinding[];
}
const fieldValue=(doc:DocumentValue|undefined,keys:readonly string[]):DocumentValue|undefined =>
    keys.reduce<DocumentValue|undefined>((v,key)=>isDocumentObject(v)&&Object.hasOwn(v,key)?v[key]:undefined,doc);

/** The generic validator knows only required non-empty fields and a read port.
 * The caller chooses on-disk or proposed generated evidence. */
export async function validateProjectFiles(paths:PathOperations,formats:StructuredFileFormats,contexts:readonly ModuleContext[],
    read:ValidationRead,rules:readonly ValidationRule[]):Promise<ValidationResult>{
    const findings:ValidationFinding[]=[];
    for(const context of contexts){
        const {module,project}=context;
        const add=(code:string,file:string,message:string)=>findings.push({code,project:project.name,module:module.name,directory:module.directory,file,message});
        let requirements:readonly FileRequirement[];
        try{requirements=rules.flatMap(rule=>rule(context));}
        catch(e){add('validation-configuration',module.file,String(e));continue;}
        const byFile=new Map<string,FileRequirement[]>();
        for(const requirement of requirements){
            const list=byFile.get(requirement.file)??[];list.push(requirement);byFile.set(requirement.file,list);
        }
        for(const [file,checks] of byFile){
            try{
                const bytes=await read(context,file);
                if(!bytes){add('missing-required-file',file,'Required file is missing');continue;}
                const doc=decodeDocument(paths,file,bytes,formats);
                if(isErrors(doc)||!isDocumentObject(doc.value)){add('invalid-required-file',file,'Required file is not a valid structured document');continue;}
                for(const check of checks){
                    const v=fieldValue(doc.value,check.field);
                    if(typeof v!=='string'||!v.trim())add(check.code,file,check.message);
                }
            }catch(e){add('unreadable-required-file',file,String(e));}
        }
    }
    return {modules:contexts.length,findings};
}

export const validationGroups=(result:ValidationResult)=>{
    const counts=new Map<string,{code:string;message:string;count:number}>();
    for(const f of result.findings){
        const key=f.code+'\0'+f.message,previous=counts.get(key);
        counts.set(key,{code:f.code,message:f.message,count:(previous?.count??0)+1});
    }
    return [...counts.values()];
};
