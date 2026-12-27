import {createRequire} from 'node:module';
import {runCommandFixture} from '../../support/test-support/command-fixture.mjs';
const require=createRequire(import.meta.url);
const {registerHistoryCommands}=require('../src');
const {localFileAccess}=require('@laoban/filesystem-local');
const {readLocalDirectoryEntries}=require('@laoban/filesystem-local');
const {localObservationStore:createObservationStore,localLogPaths}=require('@laoban/node-session');
const observationFiles=require('@laoban/filesystem-local');
const localObservationStore=root=>createObservationStore(root,{paths:observationFiles.nativePathOperations,inspect:observationFiles.inspectLocalPath,list:observationFiles.readLocalDirectoryEntries,readBytes:observationFiles.readLocalBinaryFile});

// Deliberately no CLI composition, script runner or project discovery service.
export function runHistory(cwd,args,overrides={}){
    return runHistoricalCommand(cwd,['admin',...args],overrides);
}
export function runLog(cwd,args,overrides={}){
    return runHistoricalCommand(cwd,['log',...args],overrides);
}
function runHistoricalCommand(cwd,args,overrides){
    return runCommandFixture(args,(cli,root,out)=>{
        const admin=cli.command(root,'admin');
        registerHistoryCommands(cli,root,admin,{
            sessionData:require('@laoban/session').filesystemSessionData({paths:localFileAccess.paths,inspect:localFileAccess.inspectEntry??localFileAccess.inspect,readBytes:localFileAccess.readBytes,list:readLocalDirectoryEntries}),
            configFiles:localFileAccess,logPaths:localLogPaths,list:readLocalDirectoryEntries,
            observationSource:localObservationStore,cwd:()=>cwd,
            output:out.writeOut,error:out.writeErr,...overrides
        });
    });
}
