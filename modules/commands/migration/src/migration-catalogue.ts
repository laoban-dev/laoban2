import {decodeDocument,isDocumentObject} from '@laoban/config-discovery';
import {valueOrThrow} from '@laoban/errors';
import type {MigrationCommandServices} from './index';

export const defaultMigrationCatalogue='templates';
const previousMigrationCatalogue='templates2';

/** V1 templates are outside .laoban. Keep an already migrated catalogue
 * usable, but never silently split a partial migration across two folders. */
export async function migrationCatalogue(root:string,services:MigrationCommandServices):Promise<string>{
    const {configFiles:files,migrationPaths:paths,formats}=services;
    const inspect=files.inspectEntry??files.inspect;
    const folder=paths.join(root,'.laoban');
    const kind=await inspect(folder);
    if(kind===undefined)return defaultMigrationCatalogue;
    if(kind!=='directory')throw Error('Expected ordinary migration directory: .laoban');
    const config=paths.join(folder,'laoban.yaml');
    const configKind=await inspect(config);
    if(configKind!==undefined){
        if(configKind!=='file')throw Error('Expected ordinary project configuration: .laoban/laoban.yaml');
        const document=valueOrThrow(decodeDocument(files.paths,config,await files.readBytes(config),formats));
        if(!isDocumentObject(document))throw Error('Expected project configuration object: .laoban/laoban.yaml');
        if(document.templates!==undefined){
            if(document.templates===defaultMigrationCatalogue||document.templates===previousMigrationCatalogue)return document.templates;
            throw Error('Existing V2 template registration requires manual template migration');
        }
    }
    const standard=await inspect(paths.join(folder,defaultMigrationCatalogue));
    const previous=await inspect(paths.join(folder,previousMigrationCatalogue));
    if(standard!==undefined&&previous!==undefined)
        throw Error('Both .laoban/templates and .laoban/templates2 exist; reconcile the catalogues before migrating');
    return previous===undefined?defaultMigrationCatalogue:previousMigrationCatalogue;
}
