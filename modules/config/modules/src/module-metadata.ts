import {configurationFileSource,identifyLocalName,isDocumentObject} from '@laoban/config-discovery';
import type {DocumentObject,DocumentValue,LocalFileAccess,StructuredFileFormats} from '@laoban/config-discovery';
import {discoverAll,dependencyOrder,traverseFragments} from '@laoban/graph';
import {errors,value,flatMapErrorsOr,flatMapErrorsOrK,mapErrorsOr} from '@laoban/errors';
import type {ErrorsOr} from '@laoban/errors';

export interface ResolvedModuleMetadata {
    readonly fields:DocumentObject;
    readonly parents:readonly string[];
}

const metadataFields=(source:string,raw:DocumentValue):ErrorsOr<DocumentObject>=>{
    if(!isDocumentObject(raw))return errors(source+': expected module metadata object');
    if(Object.hasOwn(raw,'inheritedBy'))return errors(source+': module metadata parents cannot use inheritedBy; module identity must be resolved before guards');
    const {parents,...fields}=raw;
    return value(fields);
};

/** Share canonical file identity, parent ordering and cycle diagnostics with project configuration.
 * Metadata is unconditional and atomic at each property key. */
export async function resolveModuleMetadata(files:LocalFileAccess,formats:StructuredFileFormats,file:string,authored:DocumentObject):Promise<ErrorsOr<ResolvedModuleMetadata>>{
    const source=configurationFileSource(files,formats);
    return flatMapErrorsOrK(await identifyLocalName(files,file),async root=>
        flatMapErrorsOrK(await discoverAll({...source,fetch:name=>name===root?Promise.resolve(value(authored)):source.fetch(name)},root),async graph=>
            flatMapErrorsOr(traverseFragments(graph,metadataFields),fragments=>
                mapErrorsOr(dependencyOrder(fragments),order=>({
                    fields:order.reduce((fields,name)=>({...fields,...fragments.fragments.get(name)!.value}),{} as DocumentObject),
                    parents:order.filter(name=>name!==root)
                })))));
}
