import {object} from '@laoban/architecture';
import type {ArchitectureModule, DependencyFact, LanguageAcquirer, Scope, SourceFacts, SourceText} from '@laoban/architecture';
import {errors, value} from '@laoban/errors';
import type {ErrorsOr} from '@laoban/errors';

/** Acquisition is deliberately limited to authoritative authored dependency maps. */
export const typescriptDependencyFields = {
    production:['contributions','package.json','dependencies'],
    peer:['contributions','package.json','peerDependencies']
} as const;
export function typescriptDependencies(module:ArchitectureModule):ErrorsOr<DependencyFact[]>{
    const dependencies:DependencyFact[]=[],problems:string[]=[];
    for(const [scope,path] of Object.entries(typescriptDependencyFields)){
        let current:unknown=module.authored;
        for(const field of path){
            if(current===undefined)break;
            if(!object(current)){problems.push(module.file+': expected object at '+path.join('.'));current=undefined;break;}
            current=Object.hasOwn(current,field)?current[field]:undefined;
        }
        if(current===undefined)continue;
        if(!object(current)){problems.push(module.file+': expected dependency map at '+path.join('.'));continue;}
        for(const [name,version] of Object.entries(current)){
            if(!name.trim()||typeof version!=='string'||!version.trim())
                problems.push(module.file+': invalid dependency '+name+' at '+path.join('.'));
            else dependencies.push({name,scope:scope as Scope});
        }
    }
    return problems.length?errors(...new Set(problems)):value(dependencies);
}
export function typescriptSourceFile(file:string):boolean{
    const parts=file.split('/');
    return /\.(?:[cm]?[jt]s|[jt]sx)$/i.test(file)&&!(/\.d\.[cm]?ts$/i.test(file))&&
        !parts.some(p=>['test','tests','__tests__','test-support','node_modules','dist','coverage','.laoban','.git'].includes(p.toLowerCase()))&&
        !/\.(test|spec)\.[^.]+$/i.test(file);
}
/** Language conformance includes test and tooling source, not test data. */
export function typescriptNonConformingSourceFile(file:string):boolean{
    if(!/\.(?:js|jsx|mjs|cjs)$/i.test(file))return false;
    const directories=file.toLowerCase().split('/').slice(0,-1);
    return !directories.some((part,index)=>
        ['node_modules','dist','coverage','vendor','vendored','.git','__fixtures__'].includes(part)||
        (part==='fixtures'&&['test','tests','__tests__','test-support'].includes(directories[index-1]??'')));
}
/** Keep the compiler out of ordinary CLI startup and components-only checks. */
export function typescriptSource(source:SourceText):ErrorsOr<SourceFacts>{
    return (require('./source') as typeof import('./source')).typescriptSource(source);
}
export const typescriptArchitecture:LanguageAcquirer={
    sourceFile:typescriptSourceFile,nonConformingSourceFile:typescriptNonConformingSourceFile,
    dependencies:typescriptDependencies,source:typescriptSource
};
