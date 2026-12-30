import {nativeLaobanVersion,nativeRuntimeVersions} from '@laoban/cli-commander';
import {findOptionalWorkspaceRoot,readLocalDocument,workspaceMarker} from '@laoban/config-discovery';
import {parseProject,readProjectVersion} from '@laoban/module-discovery';
import {isValue} from '@laoban/errors';
import type {CommandServices} from './commands';

type VersionServices=Pick<CommandServices,'cwd'|'configFiles'|'formats'|'discoverPnpmVersion'>;

/** Read just the nearest project's identity and version, not its module graph,
 * scripts, generated manifests or metrics. A broken project cannot hide the
 * executable and runtime versions needed to diagnose it. */
async function projectVersion(services:VersionServices):Promise<string>{
    const {configFiles:files,formats}=services;
    const root=await findOptionalWorkspaceRoot(files,services.cwd());
    if(!isValue(root))return 'unavailable ('+root.errors.join('; ')+')';
    if(root.value===undefined)return 'not found (No .laoban directory found above '+services.cwd()+')';
    const config=workspaceMarker(files.paths,root.value,'laoban.yaml');
    // Match optional project help: an operational .laoban directory is not a project.
    if(await files.inspect(config)===undefined)return 'not found (Missing workspace configuration: '+config+')';
    const doc=await readLocalDocument(files.paths,files.readBytes,config,formats);
    if(!isValue(doc))return 'unavailable ('+doc.errors.join('; ')+')';
    const project=parseProject(files.paths,root.value,doc.value);
    if(!isValue(project))return 'unavailable ('+project.errors.join('; ')+')';
    const version=await readProjectVersion(files,root.value,formats);
    return project.value.identity.name+' — '+(isValue(version)?version.value??'unversioned':'version unavailable ('+version.errors.join('; ')+')');
}

export async function versionReport(services:VersionServices):Promise<string>{
    const runtime=nativeRuntimeVersions();
    const [laoban,project,pnpm]=await Promise.all([
        nativeLaobanVersion(),
        projectVersion(services).catch(error=>'unavailable ('+String(error)+')'),
        Promise.resolve().then(()=>services.discoverPnpmVersion?.()).catch(()=>undefined)
    ]);
    return [
        'Laoban: '+laoban,
        'Node.js: '+runtime.node,
        'V8: '+runtime.v8,
        'OS: '+runtime.os,
        'Architecture: '+runtime.architecture,
        'pnpm: '+(pnpm??'unavailable'),
        'Project: '+project
    ].join('\n')+'\n';
}
