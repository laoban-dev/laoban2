import {isDocumentObject} from '@laoban/config-discovery';
import type {DocumentObject} from '@laoban/config-discovery';

// Deliberately small migration policy, not an approval of every dependency.
const defaultBuildPermissions=['@parcel/watcher','esbuild'] as const;
const otherBuildPolicyKeys=['permissions','onlyBuiltDependencies','onlyBuiltDependenciesFile',
    'neverBuiltDependencies','ignoredBuiltDependencies','dangerouslyAllowAllBuilds','ignoreScripts'] as const;

export function migrationBuildPermissions(manager:string,workspace:DocumentObject,pnpm:DocumentObject,manifest:DocumentObject){
    const added:string[]=[],warnings:string[]=[];
    const unchanged=()=>({workspace,added,warnings});
    // allowBuilds first appeared in pnpm 10.26. Preserve older pinned versions.
    const version=/^pnpm@(\d+)\.(\d+)\.(\d+)/.exec(manager);
    if(!version||Number(version[1])<10||Number(version[1])===10&&Number(version[2])<26){
        warnings.push('Default dependency build permissions not added: allowBuilds requires pnpm 10.26 or later.');
        return unchanged();
    }
    const authored=manifest.dependenciesMeta;
    const yarnBuildPolicy=isDocumentObject(authored)&&Object.values(authored).some(v=>isDocumentObject(v)&&v.built!==undefined);
    // Alternate/older approval formats require their own migration rules.
    // Do not introduce an allowBuilds map that could make their denials inert.
    if(yarnBuildPolicy||pnpm.allowBuilds!==undefined||otherBuildPolicyKeys.some(k=>workspace[k]!==undefined||pnpm[k]!==undefined)){
        warnings.push('Existing dependency build policy retained; default build permissions not added. Review compatibility with the selected pnpm version.');
        return unchanged();
    }
    const existing=workspace.allowBuilds;
    if(existing!==undefined&&!isDocumentObject(existing))throw Error('pnpm-workspace.yaml allowBuilds: expected an object');
    const policy:DocumentObject=existing??{};
    const selectors=Object.keys(policy);
    for(const name of defaultBuildPermissions){
        // Respect version/protocol-specific decisions as well as bare names.
        // A broader default would change the scope of an authored decision.
        if(selectors.some(key=>key===name||key.startsWith(name+'@')||key==='*'))continue;
        added.push(name);
    }
    return {workspace:added.length?{...workspace,allowBuilds:{...policy,...Object.fromEntries(added.map(name=>[name,true]))}}:workspace,added,warnings};
}

export function renderMigrationBuildPermissions(added:readonly string[]):string[]{
    return added.length?['Dependency build permissions:',...added.map(name=>'  allow '+name+' (migration default)')]:
        ['Dependency build permissions: no defaults added'];
}
