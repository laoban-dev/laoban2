import {errors,isValue,value} from '@laoban/errors';
import type {ErrorsOr} from '@laoban/errors';
import {object} from './dependency-policies';
import type {ArchitectureModule,Violation} from './policies';

/** Literal canonical portable paths, not globs or platform-dependent paths. */
export const isPortableArchitecturePath=(path:unknown):path is string=>
    typeof path==='string'&&!path.includes('${')&&path.split('/').every(part=>
        part!=='.'&&part!=='..'&&/^[^<>:"|?*\\\x00-\x1f]+$/.test(part)&&part===part.trim()&&
        !part.endsWith('.')&&!/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part));

function pathList(raw:unknown,label:string,allowRoot=false):ErrorsOr<readonly string[]>{
    if(!Array.isArray(raw)||!raw.length||!raw.every(path=>(allowRoot&&path==='.')||isPortableArchitecturePath(path)))
        return errors(label+': expected a non-empty array of literal portable relative paths'+(allowRoot?' (or "." for the workspace root)':''));
    if(new Set(raw).size!==raw.length)return errors(label+': duplicate path');
    return value(raw as string[]);
}

export function parseRequiredModuleFiles(raw:unknown):ErrorsOr<readonly string[]|undefined>{
    return raw===undefined?value(undefined):pathList(raw,'architecture.requiredModuleFiles');
}

/** Every component must opt in explicitly when ownership is enabled. An absent
 * restriction in a disabled policy does not change existing projects. */
export function componentDirectories(definitions:ReadonlyMap<string,unknown>,required:boolean):ErrorsOr<ReadonlyMap<string,readonly string[]>>{
    const directories=new Map<string,readonly string[]>(),problems:string[]=[];
    for(const [name,definition] of definitions){
        const raw=object(definition)?definition.directories:undefined;
        if(raw===undefined&&!required)continue;
        const parsed=pathList(raw,'.laoban/components.yaml: '+name+'.directories',true);
        if(isValue(parsed))directories.set(name,parsed.value);
        else problems.push(...parsed.errors);
    }
    return problems.length?errors(...problems):value(directories);
}

const within=(directory:string,root:string)=>root==='.'||directory===root||directory.startsWith(root+'/');

export function checkComponentOwnership(modules:readonly ArchitectureModule[],definitions:ReadonlyMap<string,unknown>):Violation[]{
    const parsed=componentDirectories(definitions,true);
    if(!isValue(parsed))return parsed.errors.map(message=>({policy:'component-ownership',code:'acquisition-failed',message}));
    return modules.flatMap(module=>{
        const allowed=module.component===null?undefined:parsed.value.get(module.component);
        return !allowed||allowed.some(root=>within(module.directory,root))?[]:[{
            policy:'component-ownership',code:'misplaced-module',module:module.name,file:module.file,
            message:module.name+' declares component '+module.component+' but is located at '+module.directory+
                '; expected a directory within '+allowed.join(', ')
        }];
    });
}

export type ModuleFileFacts=ReadonlyMap<string,ErrorsOr<boolean>>;
export const moduleFilePath=(module:ArchitectureModule,file:string)=>module.directory==='.'?file:module.directory+'/'+file;

export function checkRequiredModuleFiles(modules:readonly ArchitectureModule[],required:readonly string[],facts:ModuleFileFacts):Violation[]{
    return modules.flatMap(module=>required.flatMap(local=>{
        const file=moduleFilePath(module,local),observed=facts.get(file);
        const finding={policy:'required-module-files' as const,module:module.name,file};
        if(!observed||!isValue(observed))return [{...finding,code:'acquisition-failed',
            message:observed?observed.errors.join('; '):'No file existence evidence for '+file}];
        return observed.value?[]:[{...finding,code:'missing-module-file',
            message:module.name+': required ordinary file missing: '+file}];
    }));
}
