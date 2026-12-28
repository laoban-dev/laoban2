import {canonicaliseConfiguration, discoverConfiguration, findOptionalWorkspaceRoot, mergeContributions, orderedContributions, workspaceMarker} from '@laoban/config-discovery';
import type {CanonicalConfiguration} from '@laoban/config-discovery';
import {flatMapErrorsOrK, flatMapErrorsOr, isErrors, mapErrorsOr, value} from '@laoban/errors';
import {parseProject} from '@laoban/module-discovery';
import type {CommandServices} from './commands';

/** A catalogue of declarations, not an execution plan: guarded contributions
 * can apply to different modules, so include all potential scripts. */
export function declaredScriptHelp(project:string, canonical:CanonicalConfiguration):string {
    const fragments=mergeContributions(orderedContributions(canonical).map(([name,contribution])=>({name,contribution,included:true})));
    const names=Object.keys(fragments).sort();
    const width=Math.max(0,...names.map(name=>name.length));
    const lines=names.map(name=>'  '+name.padEnd(width)+'  '+(fragments[name]!.description?.replace(/\s+/g,' ').trim()??'(no description)'));
    return ['Project: '+project, ...(names.length?['','Scripts (declared; availability may depend on module):',...lines]:['','No configured scripts.']),'',''].join('\n');
}

type HelpServices=Pick<CommandServices,'configFiles'|'formats'|'cwd'|'executors'|'error'>;
export async function projectScriptHelp(services:HelpServices):Promise<string>{
    const files=services.configFiles;
    const result=await flatMapErrorsOrK(await findOptionalWorkspaceRoot(files,services.cwd()),async root=>{
        if(root===undefined)return value('');
        return flatMapErrorsOrK(await discoverConfiguration(files,workspaceMarker(files.paths,root,'laoban.yaml'),services.formats),async graph=>
            flatMapErrorsOr(parseProject(files.paths,root,graph.fragments.get(graph.root)!.value),project=>
                mapErrorsOr(canonicaliseConfiguration(graph,services.executors.syntax),canonical=>declaredScriptHelp(project.identity.name,canonical))));
    });
    if(isErrors(result)){
        services.error('Cannot list project scripts: '+result.errors.join('; ')+'\n');
        return '';
    }
    return result.value;
}
