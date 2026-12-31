import {errors,isValue,makeErrorFromException} from '@laoban/errors';
import {acquireSourceEvidence,discoverModuleSources,readSourceFacts} from '@laoban/source-analysis';
import type {SourceFiles} from '@laoban/source-analysis';
import type {ErrorsOr} from '@laoban/errors';
import {moduleFilePath} from './module-conventions';
import type {ModuleFileFacts} from './module-conventions';
import {evaluateArchitecture,requiresArchitectureSources} from './policies';
import type {ArchitectureModule,ArchitectureReport,PolicyConfig,LanguageAcquirer,LanguageFacts,Policy,Violation,DependencyFact,ClassFact,ImportFact,GlobalFact} from './policies';

export interface ArchitectureSources extends SourceFiles {
    /** Direct inspection, independent of source walker ignore rules or contents. */
    readonly inspectFile?:(root:string,file:string)=>Promise<ErrorsOr<boolean>>;
}
async function acquireModuleFiles(config:PolicyConfig,root:string,modules:readonly ArchitectureModule[],
                                  sources:ArchitectureSources):Promise<ModuleFileFacts>{
    const facts=new Map<string,ErrorsOr<boolean>>();
    if(!config.policies.includes('required-module-files'))return facts;
    for(const module of modules)for(const required of config.requiredModuleFiles??[]){
        const file=moduleFilePath(module,required);
        if(facts.has(file))continue;
        facts.set(file,await acquireSourceEvidence('Inspect '+file,()=>sources.inspectFile?.(root,file)??
            errors('No required module file inspection configured for '+file)));
    }
    return facts;
}
/** Whole-project acquisition; language adapters only supply facts. Failed or
 * unsupported acquisition is visible even when other modules can be checked. */
export async function acquireAndCheckArchitecture(config:PolicyConfig,root:string,modules:readonly ArchitectureModule[],
                                                  definitions:ReadonlyMap<string,unknown>,sources:ArchitectureSources,
                                                  languages:ReadonlyMap<string,LanguageAcquirer>):Promise<ArchitectureReport>{
    const sourcePolicies=config.policies.filter(requiresArchitectureSources);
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
        const listed=await discoverModuleSources(root,modules,sources,'List architecture sources');
        if(!isValue(listed))unavailable(sourcePolicies,listed.errors);
        const byOwner=isValue(listed)?listed.value:undefined;
        for(const module of modules){
            const language=module.language===null?undefined:languages.get(module.language);
            if(!language){unavailable(sourcePolicies,['No architecture acquisition for language '+(module.language??'<unknown>')],module);continue;}
            const dependencies:DependencyFact[]=[],classes:ClassFact[]=[],imports:ImportFact[]=[],globals:GlobalFact[]=[];
            const nonConformingFiles:string[]=[];
            if(conformance&&!language.nonConformingSourceFile)
                unavailable(['language-conformance'],['No language conformance acquisition for language '+module.language],module);
            if(hex){
                const acquired=await acquireSourceEvidence('Acquire dependencies for '+module.name,()=>language.dependencies(module,file=>sources.read(root,file)));
                if(isValue(acquired))dependencies.push(...acquired.value);
                else unavailable(['hexagonal'],acquired.errors,module);
            }
            for(const {file,relativeFile:local} of byOwner?.get(module.name)??[]){
                if(conformance&&language.nonConformingSourceFile){
                    try{if(language.nonConformingSourceFile(local))nonConformingFiles.push(file);}
                    catch(e){unavailable(['language-conformance'],makeErrorFromException('Classify language conformance '+file,e).errors,module,file);}
                }
                if(!contentPolicies.length)continue;
                let eligible:boolean;
                try{eligible=language.sourceFile(local);}
                catch(e){unavailable(contentPolicies,makeErrorFromException('Select architecture source '+file,e).errors,module,file);continue;}
                if(!eligible)continue;
                const result=await readSourceFacts(root,file,sources,source=>language.source(source));
                if(!isValue(result)){unavailable(contentPolicies,result.errors,module,file);continue;}
                classes.push(...result.value.classes);imports.push(...result.value.imports);globals.push(...result.value.globals??[]);
            }
            facts.set(module.name,{dependencies,classes,imports,globals,nonConformingFiles});
        }
    }
    return evaluateArchitecture(config,modules,definitions,facts,violations,await acquireModuleFiles(config,root,modules,sources));
}
