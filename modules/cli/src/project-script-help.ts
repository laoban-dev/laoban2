import {canonicaliseConfiguration, discoverConfiguration, findOptionalWorkspaceRoot, mergeContributions, orderedContributions, workspaceMarker} from '@laoban/config-discovery';
import type {CanonicalConfiguration} from '@laoban/config-discovery';
import {flatMapErrorsOrK, flatMapErrorsOr, isErrors, makeErrorFromException, mapErrorsOr, value} from '@laoban/errors';
import {parseProject} from '@laoban/module-discovery';
import type {CommandServices} from './commands';
import type {RootHelpDetails} from '@laoban/cli-commander';

/** A catalogue of declarations, not an execution plan: guarded contributions
 * can apply to different modules, so include all potential scripts. */
export function declaredScriptHelp(project:string, canonical:CanonicalConfiguration):RootHelpDetails {
    const fragments=mergeContributions(orderedContributions(canonical).map(([name,contribution])=>({name,contribution,included:true})));
    const entries=Object.keys(fragments).sort().filter(name=>!fragments[name]!.hidden).map(name=>({
        term:name,description:fragments[name]!.description?.replace(/\s+/g,' ').trim()??'(no description)'
    }));
    return {heading:'Laoban 2 — '+project,sections:[{title:'Scripts',entries}]};
}

type HelpServices=Pick<CommandServices,'configFiles'|'formats'|'cwd'|'executors'|'error'>;
export async function projectScriptHelp(services:HelpServices):Promise<RootHelpDetails>{
    const files=services.configFiles;
    const result=await flatMapErrorsOrK(await findOptionalWorkspaceRoot(files,services.cwd()),async root=>{
        if(root===undefined)return value<RootHelpDetails>({});
        const config=workspaceMarker(files.paths,root,'laoban.yaml');
        // User-level operational state may also live in .laoban (not a project).
        try {
            if(await files.inspect(config)===undefined)return value<RootHelpDetails>({});
        } catch(error) {return makeErrorFromException('Identify configuration '+config,error);}
        return flatMapErrorsOrK(await discoverConfiguration(files,config,services.formats),async graph=>
            flatMapErrorsOr(parseProject(files.paths,root,graph.fragments.get(graph.root)!.value),project=>
                mapErrorsOr(canonicaliseConfiguration(graph,services.executors.syntax),canonical=>declaredScriptHelp(project.identity.name,canonical))));
    });
    if(isErrors(result)){
        services.error('Cannot list project scripts: '+result.errors.join('; ')+'\n');
        return {};
    }
    return result.value;
}
