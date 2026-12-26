import {errors,value,flatMapErrorsOr} from '@laoban/errors';
import type {ErrorsOr} from '@laoban/errors';
import type {DocumentObject} from '@laoban/config-discovery';
import {mergeVariables} from '@laoban/module-discovery';
import type {Scope} from '@laoban/script-config';
import {compileValueTemplate} from '@laoban/template';
import type {TemplateFunction} from '@laoban/template';
import type {InvocationIntent} from './intent';
import type {CompositionOptions,Group,ScriptMember} from './composition-model';

const impactedMembers=(group:Group,options:Pick<CompositionOptions,'impactedModules'>)=>group.members.filter(m=>options.impactedModules?.has(m.name)??true);

/** Validation is narrower than group membership in make/failing mode.
 * Keep that distinction for unpartitioned commands and their frontiers. */
export const validationMembers=(group:Group,options:Pick<CompositionOptions,'impactedModules'>,intent:InvocationIntent,impacted?:readonly ScriptMember[])=>
    intent.mode==='build'?group.members:impacted??impactedMembers(group,options);

export function createGroupDictionary(options:CompositionOptions,intent:InvocationIntent){
    const dictionary=(group:Group,member:ScriptMember,scope:Scope):DocumentObject=>{
        const impacted=impactedMembers(group,options);
        const directories=(members:readonly ScriptMember[])=>members.map(m=>options.paths.relative(m.projectDirectory,m.directory).split(options.paths.sep).join('/')||'.');
        const changed=options.changedModules;
        const validation=validationMembers(group,options,intent,impacted);
        const projectModules=options.projectModuleNames?.get(member.projectDirectory);
        const allValidationModules=projectModules!==undefined&&validation.length>0&&
            validation.length===projectModules.size&&validation.every(m=>projectModules.has(m.name));
        const validationDirectories=directories(validation),universe=options.workspaceSelectionDirectories?.get(member.projectDirectory);
        const selection=new Set(validationDirectories),inventory=new Set(universe);
        const exactUniverse=universe!==undefined&&validationDirectories.every(d=>inventory.has(d));
        const excluded=exactUniverse?universe.filter(d=>!selection.has(d)):[];
        const workspaceModules=group.members.map(m=>({name:m.name,directory:directories([m])[0]!,module:m.variables.module??{}}));
        return mergeVariables(scope==='workspace'?member.programVariables:member.variables,{
            profileIsolated:group.profileIsolated===true,
            workspaceModules,
            selectedModuleNames:group.members.map(m=>m.name),
            changedModuleNames:changed==null?null:group.members.filter(m=>changed.has(m.name)).map(m=>m.name),
            impactedModuleNames:impacted.map(m=>m.name),
            impactedModuleDirectories:directories(impacted),
            validationModuleNames:validation.map(m=>m.name),
            hasValidationModules:validation.length>0,allValidationModules,
            validationModuleDirectories:validationDirectories,
            workspaceSelectionKnown:exactUniverse,excludedValidationModuleDirectories:excluded
        });
    };
    return dictionary;
}
export type GroupDictionary=ReturnType<typeof createGroupDictionary>;

/** The authored selector restricts membership before impact and profiling. */
export function selectWorkspaceMembers(group:Group,selector:string,dictionary:GroupDictionary,functions:ReadonlyMap<string,TemplateFunction>):ErrorsOr<{included:readonly ScriptMember[];excluded:readonly ScriptMember[]}>{
    const representative=group.members[0]!;
    return flatMapErrorsOr(compileValueTemplate(selector,functions),evaluate=>
        flatMapErrorsOr(evaluate(dictionary(group,representative,'workspace')),names=>{
            if(!Array.isArray(names)||names.some(n=>typeof n!=='string')||new Set(names).size!==names.length)
                return errors('expected an array of distinct module names');
            const known=new Set(group.members.map(m=>m.name));
            if(names.some(n=>!known.has(n as string)))return errors('selection contains a module outside the workspace group');
            const wanted=new Set(names);
            return value({included:group.members.filter(m=>wanted.has(m.name)),excluded:group.members.filter(m=>!wanted.has(m.name))});
        }));
}
