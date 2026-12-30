import type {PathOperations} from '@laoban/config-discovery';
import {resolveModuleScripts} from '@laoban/module-discovery';
import {isErrors} from '@laoban/errors';
import {truthy} from '@laoban/template';
import type {ValidationRule} from './validation';

/** Recognise the standard TypeScript bundle's effective compilation contract.
 * Custom compilation workflows are not assumed to require an npm build script.
 * Recognising the existing bundle also validates already-migrated projects. */
export const standardCompileRule=(paths:PathOperations):ValidationRule=>context=>{
    if(context.module.language!=='typescript'||!truthy(context.module.resolved.compile??true))return [];
    const scripts=resolveModuleScripts(paths,context);
    if(isErrors(scripts))throw Error(scripts.errors.join('; '));
    const standard=scripts.value.compile?.steps.some(step=>
        'command' in step.action&&step.action.scope==='workspace'&&step.action.command==='${pnpmCommand} -r run build'&&
        step.policy.selectModules==="${workspaceModules|filter('${item.module.compile|default(true)}')|map('${item.name}')}");
    return standard?[{code:'missing-build-script',file:'package.json',field:['scripts','build'],message:'Compile-enabled module requires a non-empty build script'}]:[];
};
