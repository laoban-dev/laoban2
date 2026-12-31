import {nativeLaobanVersion,nativeRuntimeVersions} from '@laoban/cli-commander';
import {readProjectMetadata} from '@laoban/module-discovery';
import {isValue} from '@laoban/errors';
import type {CommandServices} from './commands';

type VersionServices=Pick<CommandServices,'cwd'|'configFiles'|'formats'|'discoverPnpmVersion'>;

/** Read just the nearest project's identity and version, not its module graph,
 * scripts, generated manifests or metrics. A broken project cannot hide the
 * executable and runtime versions needed to diagnose it. */
async function projectVersion(services:VersionServices):Promise<string>{
    const project=await readProjectMetadata(services.configFiles,services.cwd(),services.formats);
    if(project.kind!=='project')return (project.kind==='not-found'?'not found':'unavailable')+' ('+project.reason+')';
    const {identity,version}=project;
    return identity.name+' — '+(isValue(version)?version.value??'unversioned':'version unavailable ('+version.errors.join('; ')+')');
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
