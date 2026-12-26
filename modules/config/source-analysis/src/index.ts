import {flatMapErrorsOrK,makeErrorFromException,mapErrorsOr} from '@laoban/errors';
import type {ErrorsOr} from '@laoban/errors';
import type {SourceText} from './facts';
export * from './facts';

export interface SourceFiles {
    readonly list:(root:string)=>Promise<ErrorsOr<readonly string[]>>;
    readonly read:(root:string,file:string)=>Promise<ErrorsOr<SourceText>>;
}
export interface SourceOwner {
    readonly name:string;
    readonly directory:string;
}
export interface OwnedSource {
    readonly file:string;
    readonly relativeFile:string;
}

/** The closest enclosing module owns each path, once, in deterministic order.
 * Selection by language and interpretation of facts belong to consumers. */
export function groupOwnedSources(modules:readonly SourceOwner[],files:readonly string[]):ReadonlyMap<string,readonly OwnedSource[]>{
    const specificity=(module:SourceOwner)=>module.directory==='.'?0:module.directory.length;
    const ordered=[...modules].sort((a,b)=>specificity(b)-specificity(a));
    const groups=new Map<string,OwnedSource[]>();
    for(const file of [...new Set(files)].sort()){
        const owner=ordered.find(m=>m.directory==='.'||file.startsWith(m.directory+'/'));
        if(!owner)continue;
        const relativeFile=owner.directory==='.'?file:file.slice(owner.directory.length+1);
        const group=groups.get(owner.name)??[];
        group.push({file,relativeFile});
        groups.set(owner.name,group);
    }
    return groups;
}

/** Boundary for injected acquisition: expected external failures become
 * contextual ErrorsOr evidence; no policy decision is made here. */
export async function acquireSourceEvidence<T>(label:string,work:()=>ErrorsOr<T>|Promise<ErrorsOr<T>>):Promise<ErrorsOr<T>>{
    try{return await work();}catch(e){return makeErrorFromException(label,e);}
}

export async function discoverModuleSources(root:string,modules:readonly SourceOwner[],sources:Pick<SourceFiles,'list'>,
                                            label='List sources'):Promise<ErrorsOr<ReadonlyMap<string,readonly OwnedSource[]>>>{
    return mapErrorsOr(await acquireSourceEvidence(label,()=>sources.list(root)),files=>groupOwnedSources(modules,files));
}

/** The caller selects the path. Read and analyse once; preserve acquisition
 * warnings and never analyse a failed read. Works with any language facts. */
export async function readSourceFacts<Facts>(root:string,file:string,sources:Pick<SourceFiles,'read'>,
                                             analyse:(source:SourceText)=>ErrorsOr<Facts>):Promise<ErrorsOr<Facts>>{
    return flatMapErrorsOrK(await acquireSourceEvidence('Read '+file,()=>sources.read(root,file)),
        source=>acquireSourceEvidence('Analyse '+file,()=>analyse(source)));
}

export * from './complexity-facts';
