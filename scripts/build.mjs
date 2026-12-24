import {buildWorkspace} from './build-workspace.mjs';
try{process.exitCode=buildWorkspace();}
catch(error){console.error('Laoban build:',error instanceof Error?error.message:String(error));process.exitCode=1;}
