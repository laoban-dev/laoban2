import {findOptionalWorkspaceRoot,readLocalDocument,workspaceMarker} from '@laoban/config-discovery';
import type {LocalFileAccess,StructuredFileFormats} from '@laoban/config-discovery';
import {isValue} from '@laoban/errors';
import type {ErrorsOr} from '@laoban/errors';
import {parseProject} from './project';
import type {ProjectIdentity} from './project';
import type {GitSnapshot} from './git-changes';
import {readProjectVersion} from './version-file';

export type ProjectMetadata =
    | {readonly kind:'not-found'|'unavailable';readonly reason:string}
    | {readonly kind:'project';readonly identity:ProjectIdentity;readonly version:ErrorsOr<string|undefined>};

/** Read project identity independently of modules, templates and scripts. */
export async function readProjectMetadata(files:LocalFileAccess,start:string,formats:StructuredFileFormats):Promise<ProjectMetadata>{
    const root=await findOptionalWorkspaceRoot(files,start);
    if(!isValue(root))return {kind:'unavailable',reason:root.errors.join('; ')};
    if(root.value===undefined)return {kind:'not-found',reason:'No .laoban directory found above '+start};
    return readOwnProjectMetadata(files,root.value,formats);
}

/** Read a fixed workspace (e.g. a running workbench), without rediscovery. */
export async function readOwnProjectMetadata(files:LocalFileAccess,root:string,formats:StructuredFileFormats):Promise<ProjectMetadata>{
    const config=workspaceMarker(files.paths,root,'laoban.yaml');
    if(await files.inspect(config)===undefined)return {kind:'not-found',reason:'Missing workspace configuration: '+config};
    const doc=await readLocalDocument(files.paths,files.readBytes,config,formats);
    if(!isValue(doc))return {kind:'unavailable',reason:doc.errors.join('; ')};
    const project=parseProject(files.paths,root,doc.value);
    if(!isValue(project))return {kind:'unavailable',reason:project.errors.join('; ')};
    return {kind:'project',identity:project.value.identity,version:await readProjectVersion(files,root,formats)};
}

export interface ProjectOverview {
    readonly project:ProjectMetadata;
    readonly git:GitSnapshot;
}
export type ProjectOverviewQuery=()=>Promise<ProjectOverview>;

/** Each inspection observes the chosen workspace again, even if its authored
 * identity or Git revision changed since the caller first selected it. */
export const projectOverviewQuery=(files:LocalFileAccess,root:string,formats:StructuredFileFormats,observeGit:(root:string)=>Promise<GitSnapshot>):ProjectOverviewQuery=>
    async()=>({project:await readOwnProjectMetadata(files,root,formats),git:await observeGit(root)});
