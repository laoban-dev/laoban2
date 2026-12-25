import {isValue,makeErrorFromException} from '@laoban/errors';
import type {ErrorsOr} from '@laoban/errors';
import {evaluateArchitecture} from './policies';
import type {ArchitectureModule,ArchitectureReport,PolicyConfig,LanguageAcquirer,LanguageFacts,Policy,Violation,DependencyFact,ClassFact,ImportFact,GlobalFact,SourceText} from './policies';

export interface ArchitectureSources {
    readonly list:(root:string)=>Promise<ErrorsOr<readonly string[]>>;
    readonly read:(root:string,file:string)=>Promise<ErrorsOr<SourceText>>;
}
const owner=(file:string,modules:readonly ArchitectureModule[])=>modules.find(m=>m.directory==='.'||file.startsWith(m.directory+'/'));
const acquire=async <T>(label:string,work:()=>ErrorsOr<T>|Promise<ErrorsOr<T>>):Promise<ErrorsOr<T>>=>{
    try{return await work();}catch(e){return makeErrorFromException(label,e);}
};
/** Whole-project acquisition; language adapters only supply facts. Failed or
 * unsupported acquisition is visible even when other modules can be checked. */
export async function acquireAndCheckArchitecture(config:PolicyConfig,root:string,modules:readonly ArchitectureModule[],
                                                  definitions:ReadonlyMap<string,unknown>,sources:ArchitectureSources,
                                                  languages:ReadonlyMap<string,LanguageAcquirer>):Promise<ArchitectureReport>{
    const sourcePolicies=config.policies.filter(p=>p!=='components');
    const contentPolicies=sourcePolicies.filter(p=>p!=='language-conformance');
    const conformance=config.policies.includes('language-conformance');
    const hex=config.policies.includes('hexagonal');
    const violations:Violation[]=[];
    const facts=new Map<string,LanguageFacts>();
    function unavailable(policies:readonly Policy[],messages:readonly string[],module?:ArchitectureModule,file?:string){
        for(const policy of policies)for(const message of messages)
            violations.push({policy,code:'acquisition-failed',message,...(module?{module:module.name,file:module.file}:{}),...(file?{file}:{})});
    }
    if(sourcePolicies.length){
        const ordered=[...modules].sort((a,b)=>b.directory.length-a.directory.length);
        const listed=await acquire('List architecture sources',()=>sources.list(root));
        if(!isValue(listed))unavailable(sourcePolicies,listed.errors);
        const byOwner=new Map<string,string[]>();
        if(isValue(listed))for(const file of [...new Set(listed.value)].sort()){
            const module=owner(file,ordered);
            if(!module)continue;
            const list=byOwner.get(module.name)??[];list.push(file);byOwner.set(module.name,list);
        }
        for(const module of modules){
            const language=module.language===null?undefined:languages.get(module.language);
            if(!language){unavailable(sourcePolicies,['No architecture acquisition for language '+(module.language??'<unknown>')],module);continue;}
            const dependencies:DependencyFact[]=[],classes:ClassFact[]=[],imports:ImportFact[]=[],globals:GlobalFact[]=[];
            const nonConformingFiles:string[]=[];
            if(conformance&&!language.nonConformingSourceFile)
                unavailable(['language-conformance'],['No language conformance acquisition for language '+module.language],module);
            if(hex){
                const acquired=await acquire('Acquire dependencies for '+module.name,()=>language.dependencies(module,file=>sources.read(root,file)));
                if(isValue(acquired))dependencies.push(...acquired.value);
                else unavailable(['hexagonal'],acquired.errors,module);
            }
            for(const file of byOwner.get(module.name)??[]){
                const local=module.directory==='.'?file:file.slice(module.directory.length+1);
                if(conformance&&language.nonConformingSourceFile){
                    try{if(language.nonConformingSourceFile(local))nonConformingFiles.push(file);}
                    catch(e){unavailable(['language-conformance'],makeErrorFromException('Classify language conformance '+file,e).errors,module,file);}
                }
                if(!contentPolicies.length)continue;
                let eligible:boolean;
                try{eligible=language.sourceFile(local);}
                catch(e){unavailable(contentPolicies,makeErrorFromException('Select architecture source '+file,e).errors,module,file);continue;}
                if(!eligible)continue;
                const read=await acquire('Read '+file,()=>sources.read(root,file));
                if(!isValue(read)){unavailable(contentPolicies,read.errors,module,file);continue;}
                const result=await acquire('Analyse '+file,()=>language.source(read.value));
                if(!isValue(result)){unavailable(contentPolicies,result.errors,module,file);continue;}
                classes.push(...result.value.classes);imports.push(...result.value.imports);globals.push(...result.value.globals??[]);
            }
            facts.set(module.name,{dependencies,classes,imports,globals,nonConformingFiles});
        }
    }
    return evaluateArchitecture(config,modules,definitions,facts,violations);
}
