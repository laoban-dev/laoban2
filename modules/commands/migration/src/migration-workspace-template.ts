import type {DocumentObject} from '@laoban/config-discovery';
import {releaseTag} from '@laoban/script-config';

interface RootWorkspaceFiles {
    readonly manifest:'package.json';
    readonly workspace:'pnpm-workspace.yaml';
}

/** These are root files, not TypeScript modules. Only version/tag are dynamic;
 * existing shell strings must not be interpreted as Laoban templates. */
function workspaceTemplate({manifest,workspace}:RootWorkspaceFiles,versioned:boolean,preserveWorkspaceFormatting:boolean):DocumentObject{
    return {language:'workspace',files:versioned?[
        {file:manifest,parse:'json',inject:[{from:'version',to:'version'}]},
        {file:workspace,parse:'yaml',...(preserveWorkspaceFormatting?{preserveFormatting:true}:{}),inject:[{from:'releaseTag',to:'tag'}]}
    ]:[manifest,workspace]};
}

function templateSources(manifest:DocumentObject,workspace:DocumentObject,versioned:boolean){
    if(!versioned)return {sourceManifest:{...manifest},sourceWorkspace:{...workspace}};
    // Dynamic fields belong to normal generation, not the authored sources.
    const {version:_,...sourceManifest}=manifest;
    const {tag:__,...sourceWorkspace}=workspace;
    return {sourceManifest,sourceWorkspace};
}

interface RootWorkspaceInput {
    readonly files:RootWorkspaceFiles;
    readonly version:string|undefined;
    readonly manifestFields:DocumentObject;
    readonly workspaceFields:DocumentObject;
    readonly project:DocumentObject;
    readonly catalogue:string;
    readonly manager:string;
    readonly patterns:string[];
    readonly overrides:DocumentObject;
    readonly preserveWorkspaceFormatting:boolean;
}

/** Construct the expected root outputs, authored sources and registration
 * together, using already reconciled metadata. No file access or mutation. */
export function rootWorkspaceDocuments(input:RootWorkspaceInput){
    const {manifestFields,workspaceFields,project,catalogue,manager,patterns,overrides,version,preserveWorkspaceFormatting}=input;
    const tag=version===undefined?undefined:releaseTag(version);
    const nextManifest:DocumentObject={...manifestFields,packageManager:manager,...(version===undefined?{}:{version})};
    const nextWorkspace:DocumentObject={...workspaceFields,packages:patterns,...(Object.keys(overrides).length?{overrides}:{}),...(tag===undefined?{}:{tag})};
    return {nextManifest,nextWorkspace,...templateSources(nextManifest,nextWorkspace,version!==undefined),
        rootTemplate:workspaceTemplate(input.files,version!==undefined,preserveWorkspaceFormatting),
        nextProject:{...project,templates:catalogue,template:'workspace'},
        warnings:version===undefined?['No V2 version configuration; root version and tag are retained as literal values. Add version/releaseTag injections if versioning is introduced.']:[]};
}
