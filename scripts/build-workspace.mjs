// Source-only bootstrap: deliberately no imports from generated workspace code.
import {spawnSync} from 'node:child_process';
import {createRequire} from 'node:module';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {constants} from 'node:os';

export const repositoryRoot=fileURLToPath(new URL('../',import.meta.url));
const require=createRequire(import.meta.url);

export function runNode(file,args,{cwd,stdio='inherit'}){
    const child=spawnSync(process.execPath,[file,...args],{cwd,stdio,windowsHide:true});
    if(child.error)throw child.error;
    return child.status??(child.signal?128+(constants.signals[child.signal]??1):1);
}

// Always ask TypeScript to check the solution, rather than test for the
// existence of the CLI file (which says nothing about source freshness).
export function buildWorkspace(root=repositoryRoot,{quiet=false}={}){
    const compiler=require.resolve('typescript/bin/tsc');
    // Compiler diagnostics are normally printed to stdout. During a CLI
    // invocation they belong on stderr, keeping JSON/script output clean.
    const stdio=quiet?['inherit',2,2]:'inherit';
    const code=runNode(compiler,['-b',join(root,'tsconfig.json')],{cwd:root,stdio});
    if(code!==0)return code;
    return runNode(join(root,'modules/capabilities/init/scripts/package-demos.mjs'),quiet?['--quiet']:[],{cwd:root,stdio});
}

export function runDevelopmentCli(args,{root=repositoryRoot,cwd=process.cwd()}={}){
    const code=buildWorkspace(root,{quiet:true});
    if(code!==0)return code; // Never execute stale output after a failed build.
    return runNode(join(root,'modules/cli/dist/index.js'),args,{cwd});
}
