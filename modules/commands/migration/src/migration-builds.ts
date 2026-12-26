import {isDocumentObject} from '@laoban/config-discovery';
import type {DocumentObject} from '@laoban/config-discovery';

const reportFlags=' --pretty false --diagnostics > tsc-results.txt 2>&1';
/** Only decorate commands whose complete shell grammar is understood. Never
 * redirect an arbitrary custom pipeline or accidentally run its second stage
 * after a failed compiler. */
export function reportedBuild(command:string):string{
    if(command==='tsc'||command==='tsc -p tsconfig.json'||command==='tsc --noEmit')return command+reportFlags;
    if(command==='tsc --noEmit && vite build')return 'tsc --noEmit'+reportFlags+' && vite build';
    return command;
}
export function migrateBuildScript(doc:DocumentObject,defaultBuild?:string):DocumentObject{
    const scripts=doc.scripts;
    if(scripts!==undefined&&!isDocumentObject(scripts))return doc;
    const current=scripts?.build;
    const build=typeof current==='string'?reportedBuild(current):current===undefined?defaultBuild:undefined;
    if(build===undefined||build===current)return doc;
    return {...doc,scripts:{...scripts,build}};
}
/** A unique root npm alias for TypeScript is a publication compiler; use its
 * actual entry point (not the ambiguous tsc shim). Ordinary projects use tsc. */
export function defaultMigratedBuild(root:DocumentObject,react:boolean):string{
    if(react)return 'tsc --noEmit'+reportFlags;
    const dependencies={...(isDocumentObject(root.dependencies)?root.dependencies:{}),
        ...(isDocumentObject(root.devDependencies)?root.devDependencies:{})};
    const aliases=Object.entries(dependencies).filter(([name,v])=>/^[a-zA-Z0-9_.-]+$/.test(name)&&
        typeof v==='string'&&v.startsWith('npm:typescript@')).map(([name])=>name);
    const compiler=aliases.length===1?'node "${projectOffset}/node_modules/'+aliases[0]+'/bin/tsc"':'tsc';
    return compiler+' -p tsconfig.json'+(aliases.length===1?' --noEmit false --outDir dist --noEmitOnError':'')+reportFlags;
}
export function migrateModuleBuild(doc:DocumentObject):DocumentObject{
    if(!isDocumentObject(doc.packageJson))return doc;
    const pkg=migrateBuildScript(doc.packageJson);
    return pkg===doc.packageJson?doc:{...doc,packageJson:pkg};
}
