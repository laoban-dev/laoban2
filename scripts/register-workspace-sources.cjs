// Development only. No emitted files, type checking, or build invocation.
const fs=require('node:fs');
const path=require('node:path');
const {pathToFileURL}=require('node:url');
const {registerHooks}=require('node:module');
const ts=require('typescript');
const {workspaces,workspaceSourceResolver}=require('./workspace-sources.cjs');

function registerWorkspaceSources(root){
    const packages=[...workspaces(path.join(root,'modules'))];
    const resolveSource=workspaceSourceResolver(packages);
    const sourceRoots=packages.map(p=>path.join(p.directory,'src')+path.sep);
    const previous=require.extensions['.ts'];
    // The normal CommonJS extension search also finds extensionless .ts
    // imports. Use the existing TypeScript toolchain in transpile-only mode.
    require.extensions['.ts']=(module,filename)=>{
        if(!sourceRoots.some(dir=>filename.startsWith(dir))){
            if(previous)return previous(module,filename);
            throw Error('Not a managed workspace TypeScript source: '+filename);
        }
        const result=ts.transpileModule(fs.readFileSync(filename,'utf8'),{
            fileName:filename,compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,esModuleInterop:true,inlineSourceMap:true,inlineSources:true}
        });
        module._compile(result.outputText,filename);
    };
    return registerHooks({
        resolve(specifier,context,nextResolve){
            const entry=resolveSource(specifier);
            if(entry===undefined)return nextResolve(specifier,context);
            return nextResolve(context.conditions.includes('require')?entry:pathToFileURL(entry).href,context);
        }
    });
}
registerWorkspaceSources(path.resolve(__dirname,'..'));
module.exports={registerWorkspaceSources};
