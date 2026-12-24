import {runDevelopmentCli} from './build-workspace.mjs';
try{process.exitCode=runDevelopmentCli(process.argv.slice(2));}
catch(error){console.error('Laoban launcher:',error instanceof Error?error.message:String(error));process.exitCode=1;}
